import { afterEach, describe, expect, it, vi } from "vitest";
import { RESOURCES } from "../shared/catalog";
import { RATES } from "../shared/costs";
import { premiumReady } from "../worker/premium";
import { runOctio } from "../worker/octio";
import { prepare } from "../worker/run";

const OCTIO = RESOURCES.filter((r) => r.via === "octio");
const env = { OCTIO_API_KEY: "oct_test" } as unknown as Env;
const byId = (id: string) => RESOURCES.find((r) => r.id === id)!;

afterEach(() => vi.unstubAllGlobals());

describe("Octio tools", () => {
  it("lists five tools, each priced above its Octio cost even at the 50% holder price", () => {
    expect(OCTIO.map((r) => r.id).sort()).toEqual(["market-indicator", "market-snapshot", "options-expected-move", "options-summary", "stock-insiders"]);
    for (const r of OCTIO) {
      const rate = RATES[r.model!] as { perCall: number };
      expect(Number(r.price) * 0.5, r.id).toBeGreaterThan(rate.perCall);
    }
  });

  it("stays hidden until the Octio key is set", () => {
    for (const r of OCTIO) {
      expect(premiumReady({} as Env, r)).toBe(false);
      expect(premiumReady(env, r)).toBe(true);
    }
  });

  it("sends the key, the price cap and the query, and keeps the untrusted flag", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { symbol: "BTC", latest: { macd: -1 } }, meta: { charged: "0.001", untrusted: true } })));
    vi.stubGlobal("fetch", fetchMock);
    const r = byId("market-indicator");
    const out = await runOctio(env, r, prepare(r, { symbol: "BTC", indicator: "macd", interval: "4h" }));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://www.octio.xyz/v1/markets/indicator?symbol=BTC&indicator=macd&interval=4h");
    const h = init.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer oct_test");
    expect(h["max-cost"]).toBe("0.005");
    expect(out).toMatchObject({ symbol: "BTC", provider: "Octio", untrusted: true });
  });

  it("routes the snapshot, with closed candles only when asked", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { symbol: "JP225", price: { mark: 1 } }, meta: { charged: "0.003", untrusted: true } })));
    vi.stubGlobal("fetch", fetchMock);
    const r = byId("market-snapshot");
    await runOctio(env, r, prepare(r, { symbol: "JP225", interval: "1d", closed_only: "yes" }));
    await runOctio(env, r, prepare(r, { symbol: "BTC" }));
    const urls = fetchMock.mock.calls.map((c) => String((c as unknown as [URL])[0]));
    expect(urls[0]).toBe("https://www.octio.xyz/v1/markets/snapshot?symbol=JP225&interval=1d&closed_only=true");
    expect(urls[1]).toBe("https://www.octio.xyz/v1/markets/snapshot?symbol=BTC");
    expect(((fetchMock.mock.calls[0] as unknown as [URL, RequestInit])[1].headers as Record<string, string>)["max-cost"]).toBe("0.01");
  });

  it("rejects a market Octio does not cover before any call", () => {
    expect(() => prepare(byId("stock-insiders"), { symbol: "GME" })).toThrow(/symbol must be one of/);
  });

  it("never charges when Octio fails or has no data", async () => {
    const r = byId("options-summary");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "No data." } }), { status: 404 })));
    await expect(runOctio(env, r, { underlying: "BTC" })).rejects.toMatchObject({ status: 422, message: /not charged/ });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("oops", { status: 500 })));
    await expect(runOctio(env, r, { underlying: "BTC" })).rejects.toMatchObject({ status: 502, message: /not charged/ });
    await expect(runOctio({} as Env, r, { underlying: "BTC" })).rejects.toMatchObject({ status: 503 });
  });
});
