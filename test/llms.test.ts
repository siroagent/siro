import { describe, expect, it } from "vitest";
import { RESOURCES, ROUTER } from "../shared/catalog";
import { llmsTxt } from "../worker/llms";
import { normalizeMarket } from "../worker/markets";

describe("/llms.txt", () => {
  const txt = llmsTxt({ REPLICATE_API_TOKEN: "x", OCTIO_API_KEY: "x" } as unknown as Env, "https://siroagent.com");

  it("lists every live tool and the router with its price", () => {
    for (const r of [...RESOURCES, ROUTER]) expect(txt, r.id).toContain(`- ${r.id} (`);
    expect(txt).toContain(`${RESOURCES.length} tools`);
  });

  it("says what a failure after signing costs", () => {
    expect(txt).toContain("If the tool fails after you signed, the payment is not settled");
    expect(txt).toContain("x-siro-fail-test: 1");
    expect(txt).toContain("authorizationState(from, nonce)");
    expect(txt).toContain("Bring your own x402 v2 wallet");
    expect(txt).not.toContain("TOLLA");
  });
});

describe("prediction markets", () => {
  it("labels probability as a percent and keeps Polymarket's 0-1 price", () => {
    const m = normalizeMarket({ id: 1, question: "q", slug: "s", outcomes: '["Yes","No"]', outcomePrices: '["0.0005","0.9995"]', active: true, closed: false });
    expect(m.probabilityUnit).toBe("percent");
    expect(m.outcomes).toEqual([
      { name: "Yes", probability: 0.1, price: 0.0005 },
      { name: "No", probability: 100, price: 0.9995 },
    ]);
  });
});
