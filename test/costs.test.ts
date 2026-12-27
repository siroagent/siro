import { describe, expect, it } from "vitest";
import { RESOURCES } from "../shared/catalog";
import { RATES, costOf } from "../shared/costs";
import { Meter } from "../worker/meter";

describe("upstream costs", () => {
  it("has a published rate for every model a paid tool runs", () => {
    const models = RESOURCES.filter((r) => r.model && r.id !== "web-read").map((r) => r.model!);
    expect(models.filter((m) => !RATES[m])).toEqual([]);
    expect(RATES["@cf/openai/gpt-oss-120b"]).toBeTruthy(); // the model behind token-signal and market-brief
  });

  it("never prices a fixed-cost tool above what the caller pays", () => {
    for (const r of RESOURCES) {
      const rate = r.model ? RATES[r.model] : undefined;
      if (rate && "perCall" in rate) expect(rate.perCall, r.id).toBeLessThanOrEqual(Number(r.price));
    }
  });

  it("never prices a video sold by its length above what the caller pays", () => {
    for (const r of RESOURCES.filter((x) => x.category === "video")) {
      const cost = costOf(r.model!, { seconds: r.params!.duration as number });
      expect(cost, r.id).not.toBeNull();
      expect(cost!, r.id).toBeLessThanOrEqual(Number(r.price));
    }
    expect(costOf("bytedance/seedance-2.0-mini", { seconds: 10 })).toBeCloseTo(0.4, 9);
  });

  it("prices tokens, seconds and characters", () => {
    expect(costOf("anthropic/claude-haiku-4.5", { inTokens: 1000, outTokens: 500 })).toBeCloseTo(0.003675, 9);
    expect(costOf("elevenlabs/music", { seconds: 30 })).toBeCloseTo(0.249, 9);
    expect(costOf("elevenlabs/v3", { chars: 500 })).toBeCloseTo(0.05, 9);
    expect(costOf("google/nano-banana-pro")).toBe(0.15);
  });

  it("uses the fallback when usage is missing, and null when there is none", () => {
    expect(costOf("@cf/meta/m2m100-1.2b")).toBe(0.002);
    expect(costOf("@cf/openai/gpt-oss-120b")).toBeNull();
    expect(costOf("no/such-model")).toBeNull();
  });
});

describe("meter", () => {
  it("adds every model call, router retries included, in 6-decimal units", () => {
    const m = new Meter();
    m.add("google/nano-banana-pro");
    m.add("anthropic/claude-haiku-4.5", { inTokens: 1000, outTokens: 500 });
    expect(m.units()).toBe(153_675);
  });

  it("turns unknown once any call cannot be priced", () => {
    const m = new Meter();
    m.add("google/nano-banana-pro");
    m.add("@cf/openai/gpt-oss-120b");
    expect(m.units()).toBeNull();
  });

  it("is zero for Siro's own reads, which call no model", () => {
    expect(new Meter().units()).toBe(0);
  });
});
