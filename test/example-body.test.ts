import { describe, expect, it } from "vitest";
import { RESOURCES, ROUTER } from "../shared/catalog";
import { exampleBody } from "../worker/bazaar";
import { prepare } from "../worker/run";

// The example body a resource publishes in the x402 Bazaar metadata and in /openapi.json is the
// body a client will send first. If our own validation rejects it, the published example is wrong.
// ROUTER is a single Resource (the dynamic llm-auto router), not a list.
function allResources() {
  return [...RESOURCES, ROUTER];
}

describe("published example bodies", () => {
  it("covers every resource in the catalog and the router", () => {
    const all = allResources();
    expect(all.length).toBeGreaterThan(0);
    for (const r of all) {
      expect(r.id, "every resource needs an id").toBeTruthy();
      expect(Array.isArray(r.fields), `${r.id} needs fields`).toBe(true);
    }
  });

  it("every example body passes prepare()", () => {
    const failures: string[] = [];
    for (const r of allResources()) {
      const body = exampleBody(r);
      try {
        prepare(r, body);
      } catch (error) {
        failures.push(`${r.id}: ${(error as Error).message}`);
      }
    }
    expect(failures, `example bodies rejected by our own validation:\n${failures.join("\n")}`).toEqual([]);
  });

  it("every example body is a plain object, not a string or null", () => {
    for (const r of allResources()) {
      const body = exampleBody(r);
      expect(typeof body, r.id).toBe("object");
      expect(body, r.id).not.toBeNull();
      expect(Array.isArray(body), r.id).toBe(false);
    }
  });

  it("a resource with example values publishes them all", () => {
    const withExamples = allResources().filter((r) => r.fields.some((f) => f.example !== undefined));
    expect(withExamples.length).toBeGreaterThan(0);
    for (const r of withExamples) {
      const body = exampleBody(r);
      const expected = r.fields.filter((f) => f.example !== undefined).map((f) => f.name);
      expect(Object.keys(body).sort(), r.id).toEqual(expected.sort());
    }
  });
});

describe("coverage count", () => {
  it("reports how many example bodies were actually validated", () => {
    const all = allResources();
    let ok = 0;
    for (const r of all) {
      try {
        prepare(r, exampleBody(r));
        ok += 1;
      } catch {
        // counted as a failure by the test above; this one only measures coverage
      }
    }
    // prints in the vitest output so a reviewer can see the number the suite really exercised
    console.log(`validated ${ok} of ${all.length} example bodies`);
    expect(ok).toBe(all.length);
  });
});
