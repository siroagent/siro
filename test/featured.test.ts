import { describe, expect, it } from "vitest";
import { FEATURED, matchFeatured, normalize, probeTtl } from "../worker/discover";

describe("featured partners", () => {
  it("are https endpoints with a partner name", () => {
    for (const f of FEATURED) {
      expect(f.url, f.partner).toMatch(/^https:\/\//);
      expect(f.partner.length).toBeGreaterThan(1);
    }
  });

  it("match whole words only", () => {
    expect(matchFeatured("new token launches on Robinhood").map((f) => f.partner)).toContain("ApexFaucet");
    expect(matchFeatured("can I sell this token? honeypot").map((f) => f.partner)).toContain("ApexFaucet");
    expect(matchFeatured("weather in Paris")).toEqual([]);
    expect(matchFeatured("spooled exits")).toEqual([]);
    expect(matchFeatured("is it safe to buy this, any sell tax?").map((f) => f.partner)).toContain("Troya");
    expect(matchFeatured("which kols called it")).toEqual([]);
    expect(matchFeatured("NVDA stock token pools").map((f) => f.partner)).toContain("Bucks");
    expect(matchFeatured("where do the v4 hook fees go").map((f) => f.url)).toContain("https://bucks-check.vercel.app/undertow");
    expect(matchFeatured("hooked on stocks")).toEqual([]);
    expect(matchFeatured("should I buy or sell NVDA, any trade call?").map((f) => f.partner)).toContain("Omen");
    expect(matchFeatured("omens and portents").map((f) => f.partner)).not.toContain("Omen");
  });

  it("read the price and networks from a v2 402", () => {
    const s = normalize({
      x402Version: 2,
      resource: "https://example.com/feed",
      description: "feed",
      accepts: [
        { scheme: "exact", network: "eip155:4663", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amount: "10000", payTo: "0x1" },
        { scheme: "exact", network: "eip155:56", asset: "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d", amount: "10000000000000000", payTo: "0x1" },
      ],
      extensions: { bazaar: { info: { input: { method: "GET", queryParams: { limit: "20" } } } } },
    })!;
    expect(s.payable).toBe(true);
    expect(s.priceUsd).toBe(0.01);
    expect(s.networks).toEqual(["eip155:4663", "eip155:56"]);
    expect(s.input).toEqual({ limit: "20" });
  });

  it("keep a failed probe for a minute and a payable one for ten", () => {
    expect(probeTtl(null)).toBe(60);
    const svc = normalize({ resource: "https://example.com/x", x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000" }] });
    expect(svc?.payable).toBe(true);
    expect(probeTtl(svc)).toBe(600);
    expect(probeTtl(svc && { ...svc, payable: false })).toBe(60);
  });
});
