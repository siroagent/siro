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
/** The one settings row, as D1 would keep it across isolates. */
const store = { value: null as string | null };
const DB = {
  prepare: (sql: string) => ({
    bind: (...a: string[]) => ({
      first: async () => (store.value ? { value: store.value } : null),
      run: async () => {
        if (sql.startsWith("INSERT")) store.value = a[1];
        else if (store.value && JSON.parse(store.value).feePayer === a[1]) store.value = null;
      },
    }),
  }),
};
const shared = { ...(env as object), DB } as unknown as Env;
const nets = (reqs: { network: string }[]) => reqs.map((r) => r.network);

describe("quotes do not hang on Solana", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    store.value = null;
    solanaCall.mockReset();
    cdpFetch.mockReset();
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

  it("offers Solana at once on a new isolate after the cron has run", async () => {
    slow(1);
    const cron = (await import("../worker/solana-quote")).refreshSolanaQuote(shared, env.SOLANA_TREASURY);
    await vi.advanceTimersByTimeAsync(5);
    await cron;
    vi.resetModules();
    slow(5000);
    solanaCall.mockClear();
    cdpFetch.mockClear();
    const { allRequirements } = await import("../worker/x402");
    expect(nets(await allRequirements(shared, 1000n, ctx))).toContain(SOL);
    expect(solanaCall).not.toHaveBeenCalled();
    expect(cdpFetch).not.toHaveBeenCalled();
  });

  it("stops offering Solana when the stored answer is old and the facilitator is down", async () => {
    slow(0);
    const q = await import("../worker/solana-quote");
    const run = q.refreshSolanaQuote(shared, env.SOLANA_TREASURY);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toBe("FEE");
    cdpFetch.mockRejectedValue(new Error("down"));
    await vi.advanceTimersByTimeAsync(q.SHARED_MS - 10_000);
    expect(await q.solanaQuote(shared, env.SOLANA_TREASURY)).toBe("FEE");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await q.solanaQuote(shared, env.SOLANA_TREASURY)).toBeNull();
  });

  it("does not offer Solana when the treasury has no USDC account, and does not store an RPC failure", async () => {
    cdpFetch.mockResolvedValue(supported);
    solanaCall.mockResolvedValue({ error: { code: -1, message: "busy" } });
    const q = await import("../worker/solana-quote");
    expect(await q.refreshSolanaQuote(shared, env.SOLANA_TREASURY)).toBeNull();
    expect(store.value).toBeNull();
    solanaCall.mockResolvedValue({ result: { value: null } });
    expect(await q.refreshSolanaQuote(shared, env.SOLANA_TREASURY)).toBeNull();
    expect(JSON.parse(store.value!).readyAt).toBe(0);
  });

  it("forgets a fee payer the facilitator refused, and only that one", async () => {
    cdpFetch.mockResolvedValue(supported);
    solanaCall.mockResolvedValue({ result: { value: {} } });
    const q = await import("../worker/solana-quote");
    await q.refreshSolanaQuote(shared, env.SOLANA_TREASURY);
    await q.dropFeePayer(shared, "OTHER");
    expect(store.value).not.toBeNull();
    await q.dropFeePayer(shared, "FEE");
    expect(store.value).toBeNull();
  });
});
