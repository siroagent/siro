import { describe, expect, it } from "vitest";
import worker from "../worker/index";

// Static-asset responses have immutable headers, like the real ASSETS binding.
const asset = () => {
  const res = new Response("<html></html>", { status: 404, headers: { "content-type": "text/html", "cache-control": "public, max-age=31536000, immutable" } });
  res.headers.set = () => { throw new TypeError("Can't modify immutable headers."); };
  return res;
};
const env = { ASSETS: { fetch: async () => asset() } } as unknown as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const call = (path: string, method = "GET") => worker.fetch(new Request(`https://siroagent.com${path}`, { method }) as any, env, ctx);

describe("paths that do not exist", () => {
  it.each([["GET", "/api/nope"], ["POST", "/api/nope"], ["GET", "/api/doors/extra"]])("%s %s answers a JSON 404", async (method, path) => {
    const res = await call(path, method);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("never lets a browser keep a missing built file", async () => {
    const res = await call("/assets/shell-gone.js");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("leaves other unknown paths to the static 404 page", async () => {
    const res = await call("/nope");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("text/html");
  });
});
