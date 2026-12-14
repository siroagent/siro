import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const solanaCall = vi.fn();
const cdpFetch = vi.fn();
vi.mock("../worker/solana", () => ({ solanaCall: (...a: unknown[]) => solanaCall(...a) }));
vi.mock("../worker/cdp", () => ({ cdpEnabled: () => true, cdpFetch: (...a: unknown[]) => cdpFetch(...a) }));

const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const env = { TREASURY: "0x1111111111111111111111111111111111111111", SOLANA_TREASURY: "97wP7Wk3Cctbi6WAWgV29NcBpbUBc34BFYDeXmMe6LFa" } as unknown as Env;
const ctx = { waitUntil: vi.fn() };
const after = <T>(ms: number, v: T) => new Promise<T>((ok) => setTimeout(() => ok(v), ms));
const supported = { ok: true, json: async () => ({ kinds: [{ network: SOL, scheme: "exact", x402Version: 2, extra: { feePayer: "FEE" } }] }) };
const slow = (ms: number) => {
  solanaCall.mockImplementation(() => after(ms, { result: { value: {} } }));
  cdpFetch.mockImplementation(() => after(ms, supported));
};
const nets = (reqs: { network: string }[]) => reqs.map((r) => r.network);

describe("quotes do not hang on Solana", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("leaves Solana out of an unpaid quote when the lookup is slow, then offers it again", async () => {
    slow(5000);
    const { allRequirements, SOLANA_QUOTE_WAIT_MS } = await import("../worker/x402");
    const first = allRequirements(env, 1000n, ctx);
    await vi.advanceTimersByTimeAsync(SOLANA_QUOTE_WAIT_MS);
    expect(nets(await first)).not.toContain(SOL);
    expect(ctx.waitUntil).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(nets(await allRequirements(env, 1000n, ctx))).toContain(SOL);
  });

  it("waits for Solana when a payment came in", async () => {
    slow(5000);
    const { allRequirements } = await import("../worker/x402");
    const paid = allRequirements(env, 1000n);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await paid).find((r) => r.network === SOL)?.extra).toEqual({ feePayer: "FEE" });
  });

  it("quotes EVM-only tools without any lookup", async () => {
    solanaCall.mockClear();
    const { evmRequirements } = await import("../worker/x402");
    const reqs = evmRequirements(env, 1000n, 300);
    expect(reqs.length).toBe(4);
    expect(reqs.every((r) => r.network.startsWith("eip155:") && r.maxTimeoutSeconds === 300)).toBe(true);
    expect(solanaCall).not.toHaveBeenCalled();
  });
});
