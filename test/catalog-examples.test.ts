import { describe, expect, it } from "vitest";
import { RESOURCES, ROUTER } from "../shared/catalog";
import { exampleBody } from "../worker/bazaar";
import { prepare } from "../worker/run";

// Issue #29: the bodies built from catalog examples are published in the x402
// Bazaar metadata and in /openapi.json, so every one of them must be accepted
// by our own input validation.
describe("catalog examples", () => {
  it("every catalog example input passes validation", () => {
    for (const r of [...RESOURCES, ROUTER]) {
      const body = exampleBody(r);
      expect(() => prepare(r, body), r.id).not.toThrow();
    }
  });
});
