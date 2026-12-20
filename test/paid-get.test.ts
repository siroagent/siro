import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RESOURCES, ROUTER, getPayable } from "../shared/catalog";
import { openapi } from "../worker/openapi";

const pay = { verify: vi.fn(), settle: vi.fn(), run: vi.fn() };
vi.mock("../worker/x402", async (orig) => ({
  ...(await orig<typeof import("../worker/x402")>()),
  verifyPayment: (...a: unknown[]) => pay.verify(...a),
  settlePayment: (...a: unknown[]) => pay.settle(...a),
}));
vi.mock("../worker/run", async (orig) => ({ ...(await orig<typeof import("../worker/run")>()), execute: (...a: unknown[]) => pay.run(...a) }));

const FROM = "0x2222222222222222222222222222222222222222";
const TO = "0x1111111111111111111111111111111111111111";

describe("paid GET", () => {
  let env: any;
  let v1: typeof import("../worker/v1").v1;
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

  beforeEach(async () => {
    for (const f of Object.values(pay)) f.mockReset();
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE x402_nonces (nonce TEXT PRIMARY KEY, payer TEXT, at INTEGER)");
    db.exec("CREATE TABLE doors (day INTEGER PRIMARY KEY, resource TEXT, used INTEGER DEFAULT 0)");
    const stmt = (sql: string, args: any[] = []): any => ({
      bind: (...a: any[]) => stmt(sql, a),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    });
    env = { TREASURY: TO, SOLANA_TREASURY: "", DB: { prepare: (sql: string) => stmt(sql), batch: async () => [] } };
    pay.verify.mockResolvedValue({ ok: true, payer: FROM });
    pay.settle.mockResolvedValue({ ok: true, tx: `0x${"cd".repeat(32)}`, payer: FROM });
    pay.run.mockResolvedValue({ gwei: 1 });
    ({ v1 } = await import("../worker/v1"));
  });

  const quote = async (path: string) => {
    const res = await v1.request(path, {}, env, ctx);
    expect(res.headers.get("cache-control")).toBe("no-store");
    return { status: res.status, body: (await res.json()) as any };
  };
  let n = 0;
  const signed = async (path: string) => {
    const { body } = await quote(path);
    const now = Math.floor(Date.now() / 1000);
    const nonce = `0x${(++n).toString(16).padStart(64, "0")}`;
    const value = body.accepts[0].amount;
    const p = { x402Version: 2, accepted: body.accepts[0], payload: { signature: `0x${"11".repeat(65)}`, authorization: { from: FROM, to: TO, value, validAfter: "0", validBefore: String(now + 100), nonce } } };
    return { "payment-signature": btoa(JSON.stringify(p)) };
  };

  it("runs a data tool on the query input, then settles once", async () => {
    const path = "/gas-now?network=base";
    const headers = await signed(path);
    const res = await v1.request(path, { headers }, env, ctx);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).receipt).toMatchObject({ payer: FROM, amountUsd: 0.001 });
    expect(res.headers.get("payment-response")).toBeTruthy();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(pay.run.mock.calls[0][2]).toEqual({ network: "base" });
    expect(pay.settle).toHaveBeenCalledTimes(1);
    const again = await v1.request(path, { headers }, env, ctx);
    expect(again.status).toBe(402);
    expect(pay.settle).toHaveBeenCalledTimes(1);
  });

  it("quotes the same price as POST, without the query in the resource URL", async () => {
    const get = await quote("/gas-now?network=base");
    const post = (await (await v1.request("/gas-now", { method: "POST", body: '{"network":"base"}' }, env, ctx)).json()) as any;
    expect(get.status).toBe(402);
    expect(get.body).toEqual(post);
    expect(get.body.resource.url).toMatch(/\/gas-now$/);
  });

  it("refuses bad input before the payment is looked at", async () => {
    const path = "/token-snapshot?address=nope";
    expect((await quote(path)).body.inputError).toBeTruthy();
    const res = await v1.request(path, { headers: await signed(path) }, env, ctx);
    expect(res.status).toBe(400);
    expect(pay.verify).not.toHaveBeenCalled();
  });

  it("does not settle a call that failed", async () => {
    pay.run.mockRejectedValue(new Error("boom"));
    const res = await v1.request("/gas-now", { headers: await signed("/gas-now") }, env, ctx);
    expect(res.status).toBe(502);
    expect(pay.settle).not.toHaveBeenCalled();
  });

  it("never charges a HEAD request", async () => {
    const res = await v1.request("/gas-now", { method: "HEAD", headers: await signed("/gas-now") }, env, ctx);
    expect(res.status).toBe(405);
    expect(pay.run).not.toHaveBeenCalled();
    expect(pay.verify).not.toHaveBeenCalled();
  });

  it("still sends prompts and links to POST", async () => {
    const res = await v1.request("/translate?text=hi&target=fr", { headers: await signed("/translate") }, env, ctx);
    expect(res.status).toBe(405);
    expect(pay.verify).not.toHaveBeenCalled();
    expect(getPayable(ROUTER)).toBe(false);
    expect(RESOURCES.filter((r) => ["llm", "image", "video", "audio", "vision", "web", "content"].includes(r.category)).some(getPayable)).toBe(false);
  });

  it("is described in openapi with query parameters and no body", () => {
    const paths = openapi({} as Env, "1.0.0").paths as any;
    const op = paths["/v1/gas-now"].get;
    expect(op.parameters.map((p: any) => p.name)).toEqual(["network"]);
    expect(op.requestBody).toBeUndefined();
    expect(paths["/v1/translate"].get).toBeUndefined();
  });
});
