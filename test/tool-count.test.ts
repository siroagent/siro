import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESOURCES } from "../shared/catalog";

// The router (llm-auto) is listed last in /v1/resources and has its own OpenAPI path, but it picks one of the
// language models rather than being a tool of its own, so every public count is RESOURCES.length.
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

describe("tool count in static copy", () => {
  it("matches the catalog, so README and the pre-script hero never disagree with /api/stats", () => {
    expect(read("README.md")).toContain(`**${RESOURCES.length} tools in one catalog**`);
    expect(read("index.html")).toContain(`>${RESOURCES.length} tools from $`);
    expect(RESOURCES.some((r) => r.id === "llm-auto")).toBe(false);
  });

  it("matches the split by host on the Docs page", () => {
    const replicate = RESOURCES.filter((r) => r.via === "replicate").length;
    const gateway = RESOURCES.filter((r) => r.via === "gateway").length;
    const workersAi = RESOURCES.filter((r) => r.provider === "Workers AI").length;
    const docs = read("docs.html");
    expect(docs).toContain(`${replicate} tools run on <a href="https://replicate.com"`);
    expect(docs).toContain(`, ${workersAi} on <a href="https://developers.cloudflare.com/workers-ai/"`);
    expect(docs).toContain(`, ${gateway} (Claude, Gemini and Grok text) go to their makers`);
    expect(docs).toContain(`the other ${RESOURCES.length - replicate - gateway - workersAi} are Siro's own tools`);
  });
});
