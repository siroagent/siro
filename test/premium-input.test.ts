import { describe, expect, it } from "vitest";
import { byId, type Resource } from "../shared/catalog";
import { inputFor } from "../worker/premium";

const tool = (id: string) => byId(id) as Resource;

describe("thinking headroom", () => {
  it("adds Opus 5.5's thinking budget on top of the caller's max_tokens", () => {
    const r = tool("claude-opus-5-5");
    expect(r.think).toBe(6144);
    expect(inputFor(r, { prompt: "hi", max_tokens: 2048 }).max_tokens).toBe(8192);
    expect(inputFor(r, { prompt: "hi" }).max_tokens).toBe(1024 + 6144);
  });

  it("prices the headroom in", () => {
    expect(tool("claude-opus-5-5").price).toBe("0.23");
  });

  it("leaves models without thinking alone", () => {
    expect(inputFor(tool("claude-sonnet-5"), { prompt: "hi", max_tokens: 2048 }).max_tokens).toBe(2048);
    expect(tool("claude-sonnet-5").price).toBe("0.04");
  });
});
