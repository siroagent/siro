import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byId } from "../shared/catalog";

const pay = { verify: vi.fn(), settle: vi.fn() };
vi.mock("../worker/x402", async (orig) => ({
  ...(await orig<typeof import("../worker/x402")>()),
  verifyPayment: (...a: unknown[]) => pay.verify(...a),
  settlePayment: (...a: unknown[]) => pay.settle(...a),
}));
vi.mock("cloudflare:email", () => ({ EmailMessage: class { constructor(public from: string, public to: string, public raw: string) {} } }));

import { creditPaused, noteThrottle, offeredEnv, pauseForCredit, probeCredit } from "../worker/credit";
import { premiumReady, runPremium } from "../worker/premium";
import { routerPick } from "../worker/run";
import { v1 } from "../worker/v1";

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)");
  db.exec("CREATE TABLE x402_nonces (nonce TEXT PRIMARY KEY, payer TEXT, at INTEGER)");
  db.exec("CREATE TABLE doors (day INTEGER PRIMARY KEY, resource TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)");
  const stmt = (sql: string, args: any[] = []): any => ({
    bind: (...a: any[]) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql), batch: async () => [] };
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;
const flux = byId("flux-2-pro")!;
const answer = (status: number, body: unknown) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
const FIVE = 5 * 60_000 * 1000;

describe("Replicate credit guard", () => {
  let env: any;
  let sent: { to: string; raw: string }[];
  beforeEach(() => {
    sent = [];
    env = { TREASURY: "0x1111111111111111111111111111111111111111", SOLANA_TREASURY: "", DB: d1(), REPLICATE_API_TOKEN: "test", ALERT_EMAIL: "owner@example.test", ALERTS: { send: async (m: any) => void sent.push(m) } };
    pay.verify.mockReset();
    pay.settle.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("pauses on the first 402, tells the owner once and names the reason", async () => {
    vi.stubGlobal("fetch", answer(402, { title: "Insufficient credit", detail: "You have insufficient credit to run this model." }));
    for (let i = 0; i < 3; i++) await expect(runPremium(env, flux, { prompt: "a cat" })).rejects.toMatchObject({ status: 503, code: "tool_paused" });
    expect(await creditPaused(env)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("owner@example.test");
    expect(sent[0].raw).toContain("Subject: Siro: Replicate credit ran out\r\n");
  });

  it("does not pause on other failures", async () => {
    for (const status of [429, 500, 422]) {
      vi.stubGlobal("fetch", answer(status, { detail: "nope" }));
      await expect(runPremium(env, flux, { prompt: "a cat" })).rejects.toBeTruthy();
    }
    expect(await creditPaused(env)).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("refuses a paused tool before a quote or a signed payment, and leaves other tools alone", async () => {
    await pauseForCredit(env);
    const post = (id: string, body: unknown, headers = {}) => v1.request(`https://siroagent.com/${id}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }, env, ctx);
    for (const h of [{}, { "payment-signature": "x" }, { "x-siro-burn": "x" }]) {
      const res = await post("flux-2-pro", { prompt: "a cat" }, h);
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).error.code).toBe("tool_paused");
    }
    expect((await v1.request("https://siroagent.com/flux-2-pro", {}, env, ctx)).status).toBe(503);
    expect(pay.verify).not.toHaveBeenCalled();
    expect((await post("gas-now", { network: "base" })).status).toBe(402);
  });

  it("marks paused tools as not live and keeps them out of the router", async () => {
    const live = async () => ((await (await v1.request("https://siroagent.com/resources/flux-2-pro", {}, env, ctx)).json()) as any).live;
    expect(await live()).toBe(true);
    await pauseForCredit(env);
    expect(await live()).toBe(false);
    const offered = await offeredEnv(env);
    expect(premiumReady(offered, flux)).toBe(false);
    expect(offered.DB).toBe(env.DB);
    for (const tier of ["fast", "balanced", "frontier"]) expect(routerPick(offered, { prompt: "hi", tier }).candidates.every((m) => byId(m.id)!.via !== "replicate")).toBe(true);
  });

  it("stays paused while Replicate refuses, then comes back, cancels the probe and says so", async () => {
    await pauseForCredit(env);
    vi.stubGlobal("fetch", answer(402, {}));
    await probeCredit(env, FIVE);
    expect(await creditPaused(env)).toBe(true);
    const ok = answer(201, { id: "p", urls: { cancel: "https://api.replicate.com/v1/predictions/p/cancel" } });
    vi.stubGlobal("fetch", ok);
    await probeCredit(env, FIVE + 60_000);
    expect(ok).not.toHaveBeenCalled();
    await probeCredit(env, FIVE);
    expect(await creditPaused(env)).toBe(false);
    expect(ok.mock.calls.map((c) => c[0])).toContain("https://api.replicate.com/v1/predictions/p/cancel");
    expect(sent.map((m) => /Subject: (.*)\r/.exec(m.raw)![1])).toEqual(["Siro: Replicate credit ran out", "Siro: Replicate tools are back on"]);
    await probeCredit(env, FIVE);
    expect(ok).toHaveBeenCalledTimes(2);
  });

  it("warns about low credit once a day, only when the throttle mentions credit", async () => {
    await noteThrottle(env, "Request was throttled.");
    expect(sent).toHaveLength(0);
    await noteThrottle(env, "Rate limit reduced while your credit is low.");
    await noteThrottle(env, "Rate limit reduced while your credit is low.");
    expect(sent).toHaveLength(1);
  });

  it("an unreadable database or a failed email never breaks a call", async () => {
    expect(await creditPaused({ ...env, DB: { prepare: () => { throw new Error("down"); } } } as any)).toBe(false);
    env.ALERTS = { send: async () => { throw new Error("mail down"); } };
    await pauseForCredit(env);
    expect(await creditPaused(env)).toBe(true);
  });
});
