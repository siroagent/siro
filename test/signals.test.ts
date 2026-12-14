import { describe, expect, it } from "vitest";
import { basisOf, grade, normStance, summarize, FLAT_PCT } from "../worker/signals";

describe("signal grading", () => {
  it("bullish wins on a rise, loses on a fall, flat under the threshold", () => {
    expect(grade("bullish", 100, 101)).toEqual({ move: 1, result: "win" });
    expect(grade("bullish", 100, 99)).toEqual({ move: -1, result: "loss" });
    expect(grade("bullish", 100, 100 + FLAT_PCT / 2)).toMatchObject({ result: "flat" });
  });
  it("bearish is the mirror", () => {
    expect(grade("bearish", 100, 98).result).toBe("win");
    expect(grade("bearish", 100, 102).result).toBe("loss");
  });
  it("neutral and insufficient data are logged with their move but are not calls", () => {
    expect(grade("neutral", 100, 105)).toEqual({ move: 5, result: "no call" });
    expect(grade("insufficient data", 100, 95).result).toBe("no call");
  });
  it("no exit price is void", () => {
    expect(grade("bullish", 100, null)).toEqual({ move: null, result: "void" });
  });
  it("unknown stances count as insufficient data, never as a call", () => {
    expect(normStance("Bullish ")).toBe("bullish");
    expect(normStance("strong buy")).toBe("insufficient data");
  });
  it("grades on the token price, else the Chainlink reference", () => {
    expect(basisOf({ dex: { priceUsd: 10 } as any, reference: { priceUsd: 11 } as any })).toEqual({ basis: "dex", price: 10 });
    expect(basisOf({ dex: null as any, reference: { priceUsd: 11 } as any })).toEqual({ basis: "reference", price: 11 });
    expect(basisOf({ dex: null as any, reference: null })).toBeNull();
  });
});

describe("signal summary", () => {
  it("counts wins against losses only and averages the move in the call's direction", () => {
    const s = summarize([
      { stance: "bullish", result: "win", move_pct: 2 },
      { stance: "bearish", result: "win", move_pct: -1 },
      { stance: "bullish", result: "loss", move_pct: -3 },
      { stance: "bullish", result: "flat", move_pct: 0.1 },
      { stance: "neutral", result: "no call", move_pct: 4 },
      { stance: "bullish", result: null, move_pct: null },
    ]);
    expect(s).toMatchObject({ calls: 4, wins: 2, losses: 1, flat: 1, noCall: 1, pending: 1, hitRatePct: 66.7 });
    expect(s.avgMovePct).toBe(0.03); // (2 + 1 - 3 + 0.1) / 4
  });
  it("has no rate before anything is graded", () => {
    expect(summarize([]).hitRatePct).toBeNull();
  });
});

describe("watchlist schedule", () => {
  it("uses the same cron string as wrangler.jsonc, with day names (Cloudflare's 1 is Sunday)", async () => {
    const { readFileSync } = await import("node:fs");
    const { WATCHLIST_CRON } = await import("../worker/signals");
    expect(WATCHLIST_CRON).toContain("MON-FRI");
    expect(readFileSync("wrangler.jsonc", "utf8")).toContain(`"${WATCHLIST_CRON}"`);
  });
});
