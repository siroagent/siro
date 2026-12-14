import { describe, expect, it } from "vitest";
import { directPools, poolPrice, pricePool } from "../worker/onchain";

const AMD = "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC";
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const WETH = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";
const SPY = "0x117cc2133c37b721f49de2a7a74833232b3b4c0c";
const p = (name: string, quote: string, price: number, liq: number, vol: number, base = AMD, quoteUsd = 1) => ({
  attributes: { name, base_token_price_usd: String(price), quote_token_price_usd: String(quoteUsd), reserve_in_usd: String(liq), volume_usd: { h24: String(vol) } },
  relationships: { base_token: { data: { id: `robinhood_${base.toLowerCase()}` } }, quote_token: { data: { id: `robinhood_${quote}` } } },
});
// AMD on Robinhood Chain as GeckoTerminal listed it on 14 Dec 2026, when Chainlink said $433.40.
const amd = [
  p("AMD / SPY 0.05%", SPY, 414.27, 209436, 467098),
  p("AMD / USDG 0.3%", USDG, 433.61, 117683, 128884),
  p("AMD / USDG 1%", USDG, 436.69, 206853, 20120),
  p("AMD / USDG 0.02%", USDG, 433.55, 20281, 127913),
  p("AMD / WETH 0.3%", WETH, 434.53, 11726, 3763),
];

describe("token price", () => {
  it("ignores a busier pool paired with another stock token", () => {
    expect(pricePool(amd, "robinhood", AMD).attributes.name).toBe("AMD / USDG 0.3%");
  });
  it("is not moved by one small pool far from the rest", () => {
    const odd = [...amd, p("AMD / USDG odd", USDG, 900, 6000, 5000)];
    expect(Number(pricePool(odd, "robinhood", AMD).attributes.base_token_price_usd)).toBeLessThan(437);
  });
  it("skips thin and untraded pools, and gives nothing when none is left", () => {
    expect(pricePool([amd[0], p("thin", USDG, 1, 900, 900), p("idle", USDG, 1, 90000, 0)], "robinhood", AMD)).toBeNull();
  });
  it("keeps only pools where the token is the base side", () => {
    expect(directPools([...amd, p("MEME / USDG", USDG, 2, 9e5, 9e5, SPY)], "robinhood", AMD)).toHaveLength(4);
  });
  it("reads a dollar pool as a ratio, so a wrong dollar value on both sides cancels out", () => {
    const spy = p("SPY / USDG 0.05%", USDG, 666.3294, 453916, 1586017, SPY, 0.946824);
    expect(poolPrice(spy, "robinhood")).toBeCloseTo(703.75, 1);
  });
  it("uses WETH pools only when there is no dollar pool", () => {
    expect(pricePool([amd[0], amd[4]], "robinhood", AMD).attributes.name).toBe("AMD / WETH 0.3%");
    expect(pricePool([{ ...amd[4], attributes: { ...amd[4].attributes, volume_usd: { h24: "9e9" } } }, amd[1]], "robinhood", AMD).attributes.name).toBe("AMD / USDG 0.3%");
  });
});
