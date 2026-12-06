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
});
