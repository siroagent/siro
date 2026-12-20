import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { ownIcon } from "../shared/icons";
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
    expect(matchFeatured("run a rug scan on this token").map((f) => f.partner)).toContain("Scrooge");
    expect(matchFeatured("who launched this coin, any snipers?").map((f) => f.partner)).toContain("Scrooge");
    // The search Ask makes for a rug scan (worker/agent.ts).
    expect(matchFeatured("who launched it, first buyers").map((f) => f.partner)).toEqual(["Scrooge"]);
    expect(matchFeatured("persian rugby shirts").map((f) => f.partner)).not.toContain("Scrooge");
    expect(matchFeatured("omens and portents").map((f) => f.partner)).not.toContain("Omen");
  });

  it("finds Zolva for a backtest, not for other tests", () => {
    for (const q of ["backtest a mean reversion strategy on NVDA", "back-test momentum", "Zolva"]) expect(matchFeatured(q).map((f) => f.partner), q).toContain("Zolva");
    for (const q of ["sell test", "test my website", "momentum in physics"]) expect(matchFeatured(q).map((f) => f.partner), q).not.toContain("Zolva");
  });

  it("probes with a real input only where the service needs one to quote", () => {
    const own = FEATURED.filter((f) => f.probeInput);
    expect(own.map((f) => f.partner)).toEqual(["Zolva"]);
    for (const f of own) {
      expect(f.method).toBe("POST");
      expect(Object.keys(f.input ?? {}).length).toBeGreaterThan(0);
    }
  });

  it("reads the price from Zolva's v1 402", () => {
    const s = normalize({
      x402Version: 1,
      resource: "https://zolvaagent.app/api/x402/v1/backtest",
      accepts: [{ scheme: "exact", network: "robinhood", asset: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", maxAmountRequired: "30000", payTo: "0x1" }],
    })!;
    expect(s.payable).toBe(true);
    expect(s.priceUsd).toBe(0.03);
  });

  it("show only logos Siro serves itself, and each one exists", () => {
    const own = FEATURED.filter((f) => f.icon);
    expect(own.map((f) => f.partner)).toContain("Zolva");
    for (const f of own) {
      const path = ownIcon(f.icon);
      expect(path, f.partner).not.toBeNull();
      expect(existsSync(`public${path}`), f.partner).toBe(true);
    }
    for (const bad of ["https://example.com/logo.png", "https://siroagent.com/logos/../x.png", 'https://siroagent.com/logos/a.png" onerror="x', null]) expect(ownIcon(bad)).toBeNull();
  });

  it("with their own probe address keep a plain url, which is the one the relay knows", () => {
    const own = FEATURED.filter((f) => f.probe);
    expect(own.map((f) => f.partner)).toContain("Scrooge");
    for (const f of own) {
      expect(f.url, f.partner).not.toContain("?");
      expect(f.probe!.split("?")[0], f.partner).toBe(f.url);
      const asked = new URL(f.probe!).searchParams;
      expect([...asked.keys()].sort(), f.partner).toEqual(Object.keys(f.input ?? {}).sort());
    }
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
