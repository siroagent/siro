import { describe, expect, it } from "vitest";
import { RESOURCES, ROUTER } from "../shared/catalog";
import { SERVICE_NAME, resourceInfo, serviceTags } from "../worker/x402";

const ascii = /^[\x20-\x7e]{1,32}$/;
const ctx = { req: { url: "https://siroagent.com/v1/gas-now", path: "/v1/gas-now" } } as any;

describe("service metadata in quotes", () => {
  it("stays inside the x402 v2 limits for every tool", () => {
    expect(SERVICE_NAME).toMatch(ascii);
    for (const r of [...RESOURCES, ROUTER]) {
      const tags = serviceTags(r);
      expect(tags.length, r.id).toBeLessThanOrEqual(5);
      expect(new Set(tags).size, r.id).toBe(tags.length);
      for (const t of tags) expect(t, r.id).toMatch(ascii);
    }
  });

  it("keeps descriptions under the 500 characters Coinbase's facilitator accepts", () => {
    for (const r of [...RESOURCES, ROUTER]) expect(`${r.name}: ${r.summary}`.length, r.id).toBeLessThanOrEqual(500);
  });

  it("puts the name, tags and icon in the resource block", () => {
    const info = resourceInfo(ctx, "Gas Now", { id: "gas-now", category: "onchain" });
    expect(info).toMatchObject({ url: "https://siroagent.com/v1/gas-now", serviceName: "Siro", iconUrl: "https://siroagent.com/icon-512.png" });
    expect(info.tags).toContain("robinhood-chain");
  });
});
