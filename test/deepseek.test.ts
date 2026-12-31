import { describe, expect, it } from "vitest";
import { byId } from "../shared/catalog";
import { costOf } from "../shared/costs";
import { execute, prepare } from "../worker/run";

const answer = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 20 } });
const envWith = (content: string) => {
  const calls: { model: string; input: any }[] = [];
  const env = { AI: { run: async (model: string, input: any) => (calls.push({ model, input }), answer(content)) } } as any;
  return { env, calls };
};
const run = async (id: string, body: object, content = "42") => {
  const { env, calls } = envWith(content);
  const r = byId(id)!;
  const out = await execute(env, r, prepare(r, body));
  return { out: out as any, sent: calls[0] };
};

describe("DeepSeek V4.1 Flash", () => {
  it("keeps reasoning off on the plain tool", async () => {
    const { sent } = await run("deepseek-v4-1-flash", { prompt: "hi" });
    expect(sent.model).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(sent.input).toMatchObject({ reasoning_effort: "none", max_tokens: 1024 });
  });

  it("reasons on the thinking tool, with room on top of the caller's cap", async () => {
    const a = await run("deepseek-v4-1-flash-thinking", { prompt: "hi" });
    expect(a.sent.input).toMatchObject({ reasoning_effort: "low", max_tokens: 2048 + 4096 });
    expect(a.out).toMatchObject({ text: "42", model: "DeepSeek V4.1 Flash Thinking" });
    const b = await run("deepseek-v4-1-flash-thinking", { prompt: "hi", max_tokens: 99_999 });
    expect(b.sent.input.max_tokens).toBe(8192);
  });

  it("fails, and so does not charge, when thinking leaves no answer", async () => {
    await expect(run("deepseek-v4-1-flash-thinking", { prompt: "hi" }, "")).rejects.toMatchObject({ code: "empty_answer" });
  });

  it("costs less than its price even at one token per character and a full answer", () => {
    const r = byId("deepseek-v4-1-flash-thinking")!;
    const inTokens = r.fields.filter((f) => f.type === "string").reduce((n, f) => n + f.max!, 0);
    expect(costOf(r.model!, { inTokens, outTokens: 8192 })!).toBeLessThan(Number(r.price));
  });
});
