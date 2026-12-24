import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey } from "viem/accounts";
import { Siro, type SpendEntry } from "../cli/src/core";

// The daily cap also asks the chain how many payments this wallet made today, so emptying spend.jsonl does not reset it.
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const TREASURY = "0x1111111111111111111111111111111111111111";
const quote = (units: number) =>
  new Response(
    JSON.stringify({
      x402Version: 2,
      resource: { url: "https://siroagent.com/v1/gas-now" },
      accepts: [{ scheme: "exact", network: "eip155:4663", amount: String(units), asset: USDG, payTo: TREASURY, maxTimeoutSeconds: 120, extra: { name: "Global Dollar", version: "1" } }],
    }),
    { status: 402, headers: { "content-type": "application/json" } },
  );
const paid = (units: number, payer: string) =>
  new Response(JSON.stringify({ resource: "gas-now", result: { ok: true }, receipt: { network: "eip155:4663", asset: "USDG", amountUsd: units / 1e6, payer, tx: "0xabc", ms: 5 } }), { status: 200 });
const noTier = () => new Response(JSON.stringify({ siro: 0, tier: null, freeLeftToday: 0, freeTools: [] }), { status: 200 });
const REQ = { chain: { key: "robinhood", vm: "evm" }, asset: USDG } as any;

/** A wallet whose chain shows `n` of today's nonces as already settled. */
function walletWithChain(n: number | "down", entries: SpendEntry[] = [], limits = {}) {
  const used = new Set<string>();
  const s: Siro = new Siro({
    privateKey: generatePrivateKey(),
    limits,
    ledger: { entries: () => entries, record: (e) => void entries.push(e) },
    authorizationState: async (_net, _token, _who, nonce) => {
      if (n === "down") throw new Error("rpc down");
      return used.has(nonce);
    },
  });
  if (n !== "down") for (let i = 0; i < n; i++) used.add((s as any).dayNonce(REQ, i));
  return { s, nonce: (i: number) => (s as any).dayNonce(REQ, i) as string };
}

function serve(s: Siro, units: number) {
  const calls: Headers[] = [];
  let v1 = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/holder/")) return noTier();
    calls.push(new Headers(init?.headers));
    return ++v1 === 1 ? quote(units) : paid(units, s.address);
  });
  return calls;
}
const signedNonce = (h: Headers) => JSON.parse(atob(h.get("payment-signature")!)).payload.authorization.nonce;

afterEach(() => vi.unstubAllGlobals());

describe("daily cap from the chain", () => {
  it("counts payments the chain shows but spend.jsonl lost, at the per-payment cap", async () => {
    const { s } = walletWithChain(10, [], { perPayment: 0.1, perDay: 1 });
    serve(s, 1000);
    const err = await s.call("gas-now", {}, { free: false }).catch((e) => e);
    expect(err.code).toBe("over_daily_cap");
    expect(err.message).toContain("10 payments made today that spend.jsonl does not show");
  });

  it("adds nothing when the log already holds every payment the chain shows", async () => {
    const entries: SpendEntry[] = [];
    const { s, nonce } = walletWithChain(3, entries);
    for (let i = 0; i < 3; i++) entries.push({ at: Date.now(), kind: "resource", what: "x", usd: 0.001, network: "robinhood", tx: "0x1", payer: s.address });
    const calls = serve(s, 1000);
    const out = await s.call("gas-now", {}, { free: false });
    expect(out.receipt?.amountUsd).toBeCloseTo(0.001, 9);
    expect(signedNonce(calls[1])).toBe(nonce(3));
  });

  it("signs with the first nonce of the day not yet settled", async () => {
    const { s, nonce } = walletWithChain(0);
    const calls = serve(s, 1000);
    await s.call("gas-now", {}, { free: false });
    expect(signedNonce(calls[1])).toBe(nonce(0));
  });

  it("finds the count past a power of two", async () => {
    const { s } = walletWithChain(37);
    expect(await (s as any).paidTodayOnChain({ ...REQ, chain: { key: "robinhood", vm: "evm" } })).toBe(37);
  });

  it("refuses to pay when the chain cannot be asked", async () => {
    const { s } = walletWithChain("down");
    const calls = serve(s, 1000);
    const err = await s.call("gas-now", {}, { free: false }).catch((e) => e);
    expect(err.code).toBe("cap_check_failed");
    expect(err.message).toContain("Nothing was paid");
    expect(calls.filter((h) => h.has("payment-signature"))).toHaveLength(0);
  });

  it("reads the count from the built-in RPCs, not from SIRO_RPC_*", async () => {
    const s = new Siro({ privateKey: generatePrivateKey(), rpc: { robinhood: "http://127.0.0.1:9" } });
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x" + "0".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
    });
    expect(await (s as any).paidTodayOnChain(REQ)).toBe(0);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.some((u) => u.includes("127.0.0.1"))).toBe(false);
  });

  it("asks again with a random nonce when the server says the day's nonce is already used", async () => {
    const { s, nonce } = walletWithChain(2);
    const sent: Headers[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/holder/")) return noTier();
      const h = new Headers(init?.headers);
      sent.push(h);
      if (!h.has("payment-signature")) return quote(1000);
      if (signedNonce(h) === nonce(2)) return new Response(JSON.stringify({ error: { code: "nonce_used", message: "This payment authorization was already used." } }), { status: 402 });
      return paid(1000, s.address);
    });
    const out = await s.call("gas-now", {}, { free: false });
    expect(out.receipt?.amountUsd).toBeCloseTo(0.001, 9);
    const signed = sent.filter((h) => h.has("payment-signature")).map(signedNonce);
    expect(signed).toHaveLength(2);
    expect(signed[0]).toBe(nonce(2));
    expect(signed[1]).not.toBe(nonce(2));
  });

  it("another key gives other nonces", () => {
    expect(walletWithChain(0).nonce(0)).not.toBe(walletWithChain(0).nonce(0));
  });
});
