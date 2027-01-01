import { describe, expect, it, vi } from "vitest";
import { byId, type Resource } from "../shared/catalog";
import { costOf } from "../shared/costs";
import { gatewayInput, readAnswer, runGateway } from "../worker/gateway";
import { Meter, metered } from "../worker/meter";

const tool = (id: string) => byId(id) as Resource;
const claude = (text: string, stop_reason = "end_turn") => ({ content: [{ type: "thinking", thinking: "" }, { type: "text", text }], stop_reason, usage: { input_tokens: 1000, output_tokens: 500 } });
const gemini = (text: string, finishReason = "STOP") => ({
  candidates: [{ content: { parts: [{ text: "hidden", thought: true }, { text }] }, finishReason }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
});
const envWith = (run: (...a: any[]) => Promise<unknown>) => ({ AI: { run } }) as unknown as Env;
const grok = (content: string | null, extra: Record<string, unknown> = {}, reasoning = 300) => ({
  choices: [{ message: { role: "assistant", content, reasoning_content: "private thinking", ...extra }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1500, completion_tokens_details: { reasoning_tokens: reasoning } },
});

describe("requests", () => {
  it("adds Opus 5.5's thinking room on top of the caller's max_tokens and prices it in", () => {
    const r = tool("claude-opus-5-5");
    expect(gatewayInput(r, { prompt: "hi", max_tokens: 2048 })).toMatchObject({ max_tokens: 8192, output_config: { effort: "low" } });
    expect(gatewayInput(r, { prompt: "hi" }).max_tokens).toBe(1024 + 6144);
    expect(r.price).toBe("0.23");
  });

  it("switches Sonnet 5's thinking off so the cap is all answer, and sends Haiku 4.5 no effort", () => {
    expect(gatewayInput(tool("claude-sonnet-5"), { prompt: "hi", max_tokens: 2048 })).toMatchObject({ max_tokens: 2048, thinking: { type: "disabled" } });
    expect(gatewayInput(tool("claude-haiku-4-5"), { prompt: "hi", system: "Be brief." })).toEqual({ max_tokens: 1024, system: "Be brief.", messages: [{ role: "user", content: "hi" }] });
  });

  it("sends Grok the caller's cap alone, since its reasoning is counted outside that cap", () => {
    const r = tool("grok-4-7");
    expect(gatewayInput(r, { prompt: "hi", max_tokens: 2048, system: "Be brief." })).toEqual({
      reasoning_effort: "low",
      max_completion_tokens: 2048,
      messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }],
    });
    expect(gatewayInput(r, { prompt: "hi" }).max_completion_tokens).toBe(1024);
    // The price has to cover the answer cap plus the reasoning the cap cannot hold back.
    expect(costOf(r.model!, { inTokens: 6000, outTokens: 2048 + r.think! })).toBeLessThanOrEqual(Number(r.price));
  });

  it("gives Gemini room to think, but never more tokens than the price covers", () => {
    const r = tool("gemini-3-1-pro");
    const cap = (max_tokens: number, prompt = "hi") => (gatewayInput(r, { prompt, max_tokens }).generationConfig as any).maxOutputTokens;
    expect(cap(100)).toBe(3172);
    expect(cap(2048)).toBeGreaterThan(3500);
    expect(costOf(r.model!, { inTokens: 1, outTokens: cap(2048) })).toBeLessThanOrEqual(Number(r.price));
    const long = cap(2048, "a".repeat(16000));
    expect(long).toBeGreaterThanOrEqual(2048);
    expect(costOf(r.model!, { inTokens: 16000 / 3, outTokens: long })).toBeLessThanOrEqual(Number(r.price));
  });
});

describe("answers", () => {
  it("reads the text without the thinking, and counts thinking as output", () => {
    expect(readAnswer(tool("claude-sonnet-5"), claude("Hello"))).toMatchObject({ text: "Hello", refused: false, outTokens: 500 });
    expect(readAnswer(tool("gemini-3-1-pro"), gemini("Hello"))).toMatchObject({ text: "Hello", refused: false, outTokens: 50 });
  });

  it("never returns Grok's reasoning, and bills it as output", () => {
    const a = readAnswer(tool("grok-4-7"), grok("Hello"));
    expect(a).toMatchObject({ text: "Hello", refused: false, inTokens: 1000, outTokens: 500 });
    expect(a.text).not.toContain("private thinking");
    expect(readAnswer(tool("grok-4-7"), grok(null, { refusal: "I can't help with that." })).refused).toBe(true);
  });

  it("returns the text, records the cost and keeps the gateway from logging the prompt", async () => {
    const run = vi.fn(async (..._a: any[]) => claude("Hello"));
    const m = new Meter();
    expect(await runGateway(metered(envWith(run), m), tool("claude-haiku-4-5"), { prompt: "hi" })).toEqual({ text: "Hello", model: "Claude Haiku 4.5" });
    expect(run.mock.calls[0][2]).toMatchObject({ gateway: { collectLog: false } });
    expect(m.units()).toBe(3675);
  });

  it("does not charge Grok's caller for a refusal or an empty answer", async () => {
    const r = tool("grok-4-7");
    await expect(runGateway(envWith(async () => grok(null, { refusal: "no" })), r, { prompt: "hi" })).rejects.toMatchObject({ status: 422 });
    await expect(runGateway(envWith(async () => grok("")), r, { prompt: "hi" })).rejects.toMatchObject({ code: "empty_answer" });
  });

  it("does not charge for a refusal, an empty answer or a failed call", async () => {
    const r = tool("claude-sonnet-5");
    await expect(runGateway(envWith(async () => claude("No", "refusal")), r, { prompt: "hi" })).rejects.toMatchObject({ status: 422 });
    await expect(runGateway(envWith(async () => claude("")), r, { prompt: "hi" })).rejects.toMatchObject({ code: "empty_answer" });
    await expect(runGateway(envWith(async () => { throw new Error("2021: Insufficient unified billing credits"); }), r, { prompt: "hi" })).rejects.toMatchObject({ status: 502, code: "model_failed" });
  });
});
