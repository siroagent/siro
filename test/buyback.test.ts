import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script module, no types
import { addBoost, addOwedRebates, planBurn, countable, lastPayers, payouts, planRun, splitSiro, TEAM, FUNDED, PARTNER_TEST } from "../tools/buyback-core.mjs";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const row = (id: number, payer: string, usd: number, resource = "gas-now", status = "confirmed") => ({ id, payer, usd, resource, status });

describe("buyback rule", () => {
  it("counts only confirmed calls to Siro's own tools from outside wallets, after the last run", () => {
    const rows = [row(1, A, 1), row(2, A, 1), row(3, TEAM[0], 1), row(4, FUNDED[0], 1), row(7, PARTNER_TEST[0], 1), row(5, B, 1, "some-seller"), row(6, B, 1, "gas-now", "pending")];
    expect(countable(rows, new Set(["gas-now"]), 1).map((r: { id: number }) => r.id)).toEqual([2]);
  });

  it("never counts a call paid by burning $SIRO as revenue", () => {
    const rows = [row(2, A, 1), { ...row(3, B, 1), asset: "SIRO" }];
    expect(countable(rows, new Set(["gas-now"]), 1).map((r: { id: number }) => r.id)).toEqual([2]);
  });

  it("buys half of revenue: 60% of it burned, 40% back to payers as a 20% rebate", () => {
    const p = planRun([row(1, A, 3), row(2, B, 1)]);
    expect(p.revenueUsd).toBe(4);
    expect(p.burnUsd).toBeCloseTo(1.2);
    expect(p.rebates).toEqual([
      { payer: A, paidUsd: 3, rebateUsd: 0.6 },
      { payer: B, paidUsd: 1, rebateUsd: 0.2 },
    ]);
    expect(p.buyUsd).toBeCloseTo(2);
  });

  it("carries rebates under $0.01, and Solana payers, to a later run without buying for them yet", () => {
    const sol = "8H11mpcCksCPHnaSxAWaDydcThE2rmDNN9az5kPXR99";
    const p = planRun([row(1, A, 0.02), row(2, sol, 1)]);
    expect(p.rebates).toEqual([]);
    expect(p.carryOut).toEqual({ [A]: 0.004, [sol]: 0.2 });
    expect(p.buyUsd).toBeCloseTo(0.306);
    const next = planRun([row(3, A, 0.02)], { [A]: 0.004 });
    expect(next.rebates).toEqual([]);
    expect(next.carryOut).toEqual({ [A]: 0.008 });
    const third = planRun([row(4, A, 0.01)], { [A]: 0.008 });
    expect(third.rebates).toEqual([{ payer: A, paidUsd: 0.01, rebateUsd: 0.01 }]);
  });

  it("splits the bought $SIRO by USD share, the burn taking the rounding", () => {
    const p = planRun([row(1, A, 3), row(2, B, 1)]);
    const bought = 1000n * 10n ** 18n;
    const s = splitSiro(bought, p);
    expect(s.rebates[0].siroWei).toBe(300n * 10n ** 18n);
    expect(s.rebates[1].siroWei).toBe(100n * 10n ** 18n);
    expect(s.burnWei + s.rebates[0].siroWei + s.rebates[1].siroWei).toBe(bought);
  });
});

describe("treasury boost", () => {
  it("picks the newest outside payers, once each, skipping team and funded wallets", () => {
    const C = "0x" + "c".repeat(40);
    const rows = [row(1, A, 1), row(2, B, 1), row(3, TEAM[0], 1), row(4, A, 1), row(5, C, 1, "some-seller"), row(6, FUNDED[0], 1)];
    expect(lastPayers(rows, new Set(["gas-now"]), 8)).toEqual([A, B]);
    expect(lastPayers(rows, new Set(["gas-now"]), 1)).toEqual([A]);
  });

  it("adds treasury money apart from revenue: 60% burned, 40% shared equally, one transfer per wallet", () => {
    const p = addBoost(planRun([row(1, A, 3), row(2, B, 1)]), 10, [A, "0x" + "c".repeat(40)], 0.6, "treasury");
    expect(p.revenueUsd).toBe(4);
    expect(p.boost).toMatchObject({ from: "treasury", usd: 10, burnUsd: 6, rewardUsd: 4 });
    expect(p.buyUsd).toBeCloseTo(12);
    expect(payouts(p)).toEqual([
      { payer: A, usd: 2.6 },
      { payer: B, usd: 0.2 },
      { payer: "0x" + "c".repeat(40), usd: 2 },
    ]);
    const bought = 1200n * 10n ** 18n;
    const s = splitSiro(bought, p);
    expect(s.payouts.map((x: { siroWei: bigint }) => x.siroWei)).toEqual([260n * 10n ** 18n, 20n * 10n ** 18n, 200n * 10n ** 18n]);
    expect(s.burnWei).toBe(720n * 10n ** 18n);
  });
});

describe("rule 2: buy and burn from trading fees, or revenue at $200", () => {
  it("buys 10% of the trading fees and burns all of it while revenue is under $200", () => {
    const p = planBurn([row(1, A, 3), row(2, B, 1)], 50);
    expect(p).toMatchObject({ basis: "fees", revenueUsd: 4, feesUsd: 50, buyUsd: 5, burnUsd: 5, rebateUsd: 0, rebates: [] });
    const s = splitSiro(1000n * 10n ** 18n, p);
    expect(s.payouts).toEqual([]);
    expect(s.burnWei).toBe(1000n * 10n ** 18n);
  });

  it("switches to all of the revenue in a week where revenue reaches $200", () => {
    expect(planBurn([row(1, A, 150), row(2, B, 50)], 999)).toMatchObject({ basis: "revenue", buyUsd: 200, burnUsd: 200 });
    expect(planBurn([row(1, A, 199.99)], 10)).toMatchObject({ basis: "fees", buyUsd: 1 });
  });

  it("rejects a missing fee amount", () => {
    expect(() => planBurn([], Number(undefined))).toThrow();
  });

  it("can still pay rebates promised under the first rule, on top of the burn", () => {
    const p = addOwedRebates(planBurn([row(1, A, 3), row(2, B, 0.02)], 10), [row(1, A, 3), row(2, B, 0.02)], { [B]: 0.001 });
    expect(p.burnUsd).toBe(1);
    expect(p.rebates).toEqual([{ payer: A, paidUsd: 3, rebateUsd: 0.6 }]);
    expect(p.droppedCarry).toEqual({ [B]: 0.005 });
    expect(p.carryOut).toEqual({});
    expect(p.buyUsd).toBeCloseTo(1.6);
  });
});
