import { DatabaseSync } from "node:sqlite";
import { recoverTypedDataAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byId } from "../shared/catalog";

const pay = { verify: vi.fn(), settle: vi.fn() };
vi.mock("../worker/x402", async (orig) => ({
  ...(await orig<typeof import("../worker/x402")>()),
  verifyPayment: (...a: unknown[]) => pay.verify(...a),
  settlePayment: (...a: unknown[]) => pay.settle(...a),
}));
vi.mock("cloudflare:email", () => ({ EmailMessage: class { constructor(public from: string, public to: string, public raw: string) {} } }));

import { backupBudgetLeft, backupOn } from "../worker/backup";
import { creditPaused, offeredEnv, pauseForCredit } from "../worker/credit";
import { premiumReady, runPremium } from "../worker/premium";
import { v1 } from "../worker/v1";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const PAY_TO = "0x787b6dDE608ce1AF50789b39825234E398715b51";
const IMAGE = "https://media.example.test/out.png";
const z = byId("z-image-turbo")!;
const flux = byId("flux-2-pro")!;
const krea = byId("krea-3")!; // one host only
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)");
  db.exec("CREATE TABLE doors (day INTEGER PRIMARY KEY, resource TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)");
  const stmt = (sql: string, args: any[] = []): any => ({
    bind: (...a: any[]) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql), batch: async () => [] };
}

/** TensorGrid as it answers today: a 402 with the price, then the job once a payment is signed. Replicate refuses. */
function hosts(o: { amount?: string; paid?: () => Response } = {}) {
  const seen = { replicate: 0, quotes: 0, bodies: [] as any[], payments: [] as any[] };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.startsWith("https://api.replicate.com/")) return seen.replicate++, new Response("{}", { status: 402 });
    const model = /^https:\/\/api\.tensorgrid\.run\/api\/v1\/x402\/(z-image-turbo|flux-2-pro)$/.exec(url)?.[1];
    expect(model).toBeTruthy();
    expect(init.redirect).toBe("manual");
    seen.bodies.push(JSON.parse(String(init.body)));
    const signed = new Headers(init.headers).get("payment-signature");
    if (!signed) {
      seen.quotes++;
      const accepts = [{ scheme: "exact", network: "eip155:4663", amount: o.amount ?? (model === "flux-2-pro" ? "33000" : "5500"), asset: USDG, payTo: PAY_TO, maxTimeoutSeconds: 600, extra: { name: "Global Dollar", version: "1" } }];
      return new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: 2, resource: { url }, accepts }) } });
    }
    seen.payments.push(JSON.parse(Buffer.from(signed, "base64").toString()));
    return o.paid?.() ?? new Response(JSON.stringify({ job_id: "j1", status: "completed", output: { type: "image", images: [{ url: IMAGE }] } }), { headers: { "payment-response": b64({ success: true, transaction: "0xabc" }) } });
  });
  return seen;
}

describe("TensorGrid backup", () => {
  let env: any;
  let sent: string[];
  const key = generatePrivateKey();
  beforeEach(() => {
    sent = [];
    env = { TREASURY: "0x1111111111111111111111111111111111111111", SOLANA_TREASURY: "", DB: d1(), REPLICATE_API_TOKEN: "test", TENSORGRID_BACKUP: "on", TENSORGRID_WALLET_KEY: key, ALERT_EMAIL: "owner@example.test", ALERTS: { send: async (m: any) => void sent.push(/Subject: (.*)\r/.exec(m.raw)![1]) } };
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const quote = (id: string) => v1.request(`https://siroagent.com/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "a cat" }) }, env, ctx);

  it("is off without the switch, without a key, and for tools with one host", () => {
    expect(backupOn(env, z)).toBe(true);
    expect(backupOn(env, flux)).toBe(true);
    expect(backupOn(env, krea)).toBe(false);
    expect(backupOn({ ...env, TENSORGRID_BACKUP: undefined }, z)).toBe(false);
    expect(backupOn({ ...env, TENSORGRID_WALLET_KEY: undefined }, z)).toBe(false);
  });

  it("switched off, a refusal pauses the tool as before", async () => {
    env.TENSORGRID_BACKUP = "off";
    const seen = hosts();
    await expect(runPremium(env, z, { prompt: "a cat" })).rejects.toMatchObject({ code: "tool_paused" });
    expect(seen.quotes).toBe(0);
  });

  it("takes over on the first refusal and signs exactly the quoted payment from its own wallet", async () => {
    const seen = hosts();
    expect(await runPremium(env, z, { prompt: "a cat", aspect: "16:9" })).toMatchObject({ image: IMAGE, model: "Z-Image Turbo" });
    expect(await creditPaused(env)).toBe(true);
    expect(seen.bodies[1]).toEqual({ prompt: "a cat", size: "landscape_16_9_hd", num_images: 1 });
    const { signature, authorization: a } = seen.payments[0].payload;
    expect([a.to, a.value]).toEqual([PAY_TO, "5500"]);
    const signer = await recoverTypedDataAddress({
      domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: USDG },
      types: { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type })) },
      primaryType: "TransferWithAuthorization",
      message: { ...a, value: BigInt(a.value), validAfter: 0n, validBefore: BigInt(a.validBefore) },
      signature,
    });
    expect(signer).toBe(privateKeyToAccount(key).address);
    await runPremium(env, z, { prompt: "a cat" });
    expect(seen.replicate).toBe(1); // once paused, Replicate is not asked again
  });

  it("while paused, keeps quoting only the tools with a backup", async () => {
    await pauseForCredit(env);
    expect((await quote("z-image-turbo")).status).toBe(402);
    expect((await quote("flux-2-pro")).status).toBe(402);
    expect((await quote("krea-3")).status).toBe(503);
    const offered = await offeredEnv(env);
    expect([z, flux, krea].map((r) => premiumReady(offered, r))).toEqual([true, true, false]);
  });

  it("runs FLUX.2 Pro there too, at its own price, and signs nothing above it", async () => {
    await pauseForCredit(env);
    const seen = hosts();
    expect(await runPremium(env, flux, { prompt: "a cat", aspect: "16:9" })).toMatchObject({ image: IMAGE, model: "FLUX.2 Pro" });
    expect(seen.bodies[1]).toMatchObject({ size: "landscape_16_9_hd" });
    expect(seen.payments[0].payload.authorization.value).toBe("33000");
    const dear = hosts({ amount: "36001" });
    await expect(runPremium(env, flux, { prompt: "a cat" })).rejects.toMatchObject({ code: "tool_paused" });
    expect(dear.payments).toHaveLength(0);
  });

  it("when the budget left covers only the cheaper tool, pauses the other one", async () => {
    env.TENSORGRID_DAILY_USD = "0.05";
    await pauseForCredit(env);
    hosts();
    await runPremium(env, flux, { prompt: "a cat" }); // leaves $0.017
    expect([(await quote("flux-2-pro")).status, (await quote("z-image-turbo")).status]).toEqual([503, 402]);
    const offered = await offeredEnv(env);
    expect([premiumReady(offered, flux), premiumReady(offered, z)]).toEqual([false, true]);
  });

  it("never spends past the daily budget, even when calls arrive together", async () => {
    env.TENSORGRID_DAILY_USD = "0.02";
    await pauseForCredit(env);
    const seen = hosts();
    const runs = await Promise.allSettled(Array.from({ length: 10 }, () => runPremium(env, z, { prompt: "a cat" })));
    expect(runs.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(seen.payments).toHaveLength(3);
    expect(await backupBudgetLeft(env, z)).toBe(false);
    expect((await quote("z-image-turbo")).status).toBe(503);
    expect(premiumReady(await offeredEnv(env), z)).toBe(false);
  });

  it("a zero or unreadable budget pays nothing", async () => {
    await pauseForCredit(env);
    for (const usd of ["0", "-1", "abc"]) {
      env.TENSORGRID_DAILY_USD = usd;
      const seen = hosts();
      await expect(runPremium(env, z, { prompt: "a cat" })).rejects.toMatchObject({ code: "tool_paused" });
      expect(seen.payments).toHaveLength(0);
    }
  });

  it("refuses a higher price without signing, tells the owner once and stops for the day", async () => {
    await pauseForCredit(env);
    const seen = hosts({ amount: "6001" }); // under the FLUX.2 Pro limit, over this one
    await expect(runPremium(env, z, { prompt: "a cat" })).rejects.toMatchObject({ status: 503, code: "tool_paused" });
    expect(seen.payments).toHaveLength(0);
    expect((await quote("z-image-turbo")).status).toBe(503);
    expect(sent.filter((s) => s.includes("TensorGrid"))).toHaveLength(1);
  });

  it("stops for the day when the wallet cannot pay, and never sends a second payment", async () => {
    await pauseForCredit(env);
    const seen = hosts({ paid: () => new Response(JSON.stringify({ message: "insufficient funds" }), { status: 402 }) });
    await expect(runPremium(env, z, { prompt: "a cat" })).rejects.toMatchObject({ code: "model_failed" });
    expect(seen.payments).toHaveLength(1);
    expect(await backupBudgetLeft(env, z)).toBe(false);
    expect(sent.at(-1)).toBe("Siro: the TensorGrid backup stopped");
  });

  it("a failed job, a redirect or an answer without an image is a failed call", async () => {
    await pauseForCredit(env);
    for (const [paid, code] of [
      [() => new Response("{}", { status: 500 }), "model_failed"],
      [() => new Response("{}", { status: 422 }), "model_refused"],
      [() => new Response(null, { status: 307, headers: { location: "https://elsewhere.test" } }), "model_failed"],
      [() => new Response(JSON.stringify({ status: "queued" })), "model_failed"],
    ] as const) {
      const seen = hosts({ paid });
      await expect(runPremium(env, z, { prompt: "a cat" })).rejects.toMatchObject({ code });
      expect(seen.payments).toHaveLength(1);
    }
  });
});
