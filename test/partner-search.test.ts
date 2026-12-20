import { describe, expect, it } from "vitest";
import { askedNow, partnerSearch } from "../worker/agent";

describe("questions Ask sends to a partner", () => {
  it.each([
    "Run a rug scan on 0x4471866fee3309c542386ff2a2ffa755e8298497",
    "who launched this token?",
    "what do the first buyers still hold",
    "any snipers in the launch block?",
  ])("rug scan: %s", (q) => expect(partnerSearch(q)).toBe("rug scan"));

  it.each(["can I sell this token?", "is it a honeypot", "is this a rug?", "rug check it and tell me if it can be sold"])("sell test: %s", (q) => expect(partnerSearch(q)).toBe("sell test"));

  it.each(["backtest a mean reversion strategy on NVDA", "run a back-test of momentum on ETH", "has anyone backtested buying the dip on TSLA"])("backtest: %s", (q) => expect(partnerSearch(q)).toBe("backtest"));

  it.each(["what is a backtest?", "explain backtesting", "write a python backtest script", "test my website"])("not a paid backtest: %s", (q) => expect(partnerSearch(q)).toBeNull());

  it.each(["draw a persian rug on a wooden floor with rugby players", "what is trending on Robinhood Chain", "read x402.org"])("neither: %s", (q) => expect(partnerSearch(q)).not.toBe("rug scan"));
});

describe("the message a turn answers", () => {
  const q = { role: "user", content: "run a rug scan on it" };
  it("is the user's latest message", () => expect(askedNow([{ role: "assistant", content: "hi" }, q])).toBe(q.content));
  it("is nothing after a tool result, so a paid call is not quoted twice", () => {
    expect(askedNow([q, { role: "tool", content: "result" }])).toBe("");
    expect(partnerSearch(askedNow([q, { role: "tool", content: "result" }]))).toBeNull();
  });
});
