import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../worker/index";

const asked: string[] = [];
const env = { ASSETS: { fetch: async (u: URL) => (asked.push(u.pathname), new Response("jpg")) } } as unknown as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

afterEach(() => {
  vi.useRealTimers();
  asked.length = 0;
});

describe("the link preview image", () => {
  it.each([
    ["2026-12-15T23:59:59Z", "/og.jpg"],
    ["2026-12-16T00:00:00Z", "/og-winter.jpg"],
    ["2026-12-25T23:59:59Z", "/og-winter.jpg"],
    ["2026-12-26T00:00:00Z", "/og.jpg"],
  ])("at %s is %s", async (now, file) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    await worker.fetch(new Request("https://siroagent.com/og.jpg?v=3") as any, env, ctx);
    expect(asked).toEqual([file]);
  });
});
