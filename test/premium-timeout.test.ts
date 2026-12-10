import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithin } from "../worker/premium";

afterEach(() => vi.unstubAllGlobals());

// A fetch that never answers on its own, only when its signal aborts.
const hanging = (_url: string, init: RequestInit) =>
  new Promise<Response>((_ok, fail) => init.signal?.addEventListener("abort", () => fail(init.signal!.reason)));

describe("Replicate requests stop on time", () => {
  it("turns a request that never answers into a not-charged timeout", async () => {
    vi.stubGlobal("fetch", vi.fn(hanging));
    await expect(fetchWithin("https://api.replicate.com/x", {}, 30)).rejects.toMatchObject({ status: 504, code: "render_timeout" });
  });

  it("reports an unreachable model as not charged", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down"); }));
    await expect(fetchWithin("https://api.replicate.com/x", {}, 1000)).rejects.toMatchObject({ status: 502, code: "model_failed" });
  });

  it("passes a normal answer through", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 201 })));
    expect((await fetchWithin("https://api.replicate.com/x", {}, 1000)).status).toBe(201);
  });
});
