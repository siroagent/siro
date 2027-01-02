// The weekly buyback rule as plain arithmetic, so it can be tested and checked by anyone against /api/ledger.
//
// From run 2 (13 Dec 2026): every Sunday, $SIRO is bought and all of it is burned. The buy is 10% of the $SIRO
// trading fees collected that week (run 2: 10% of the fees unclaimed so far). In a week where what wallets outside
// the team paid for Siro's own tools reaches $200, all of that week's revenue buys $SIRO instead. Nothing goes to holders.
//
// Run 1 (6 Dec) used the first rule, kept below as planRun: half of revenue bought $SIRO, 60% burned and 40%
// back to the wallets that paid (a usage rebate).

// Lower case, the Solana wallet too: payers are lowercased before they are compared.
export const TEAM = ["0xbe56078a113c27802502ab78e20e7fe79e3ed8b4", "0x77875ca3e5077493d8b2d4f273d7d4a740da70ad", "0xa6f3f0702ccc817436983e78250df00b28d4ba17", "0x2b66f1a31285782f43c5c3b74ad5e18664abd422", "0x2e08a3f5023405c249828c48fc6b67b2dbaf33dd", "0x7ba127c9d45a81a431920f2d015b4dca5707a1d5", "8h11mpcckscphnasxawadydcthe2rmdnn9az5kpxr99"];
// Wallets Siro paid (the MVA field test, 4 Dec 2026): their calls are Siro's own money coming back.
export const FUNDED = ["0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a", "0x3af7e56541264df9059a43cfd8e9e205bc7e56b4"];
// Partner test wallets (TOLLA Network, TOLLA Pass integration, Dec 2026): a partner testing its wallet is not outside usage.
export const PARTNER_TEST = [
  "0xb217ab05ea20e0e5f53d44560ffdf8a445fdf43c",
  "0x24620eb4e3e8f0f6d520ca01e7f50f58c40517c1",
  "0xd55a1c70940ced83cc0654d30e136c922cf6e9a5",
  "0xeb586a59740a59ef0c70cdd288f92aee5cc57ed6",
  "0x12e0223287d5871420ab9e1ae815ff8e1aaed907",
];
export const FEE_SHARE = 0.1;
export const REVENUE_SHARE = 1;
export const REVENUE_THRESHOLD_USD = 200;
// First rule (run 1): half of revenue, 60% burned, 40% usage rebate.
export const BUY_SHARE = 0.5;
export const BURN_SHARE = 0.6;
export const REBATE_SHARE = 0.4;
/** Rebates under this many USD wait for the next run instead of becoming dust transfers. */
export const MIN_REBATE_USD = 0.01;

const evm = (a) => /^0x[0-9a-f]{40}$/.test(a);
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** Confirmed calls after `lastId`, paid by wallets outside the team for Siro's own tools. */
export function countable(rows, toolIds, lastId) {
  return rows.filter((r) => {
    const payer = r.payer.toLowerCase();
    // A call paid by burning $SIRO brought no money in, so it is never revenue for the buyback.
    return r.id > lastId && r.status === "confirmed" && r.asset !== "SIRO" && toolIds.has(r.resource) && !TEAM.includes(payer) && !FUNDED.includes(payer) && !PARTNER_TEST.includes(payer);
  });
}

/**
 * One run under the current rule, in USD: everything bought is burned. `feesUsd` is the $SIRO trading fees the
 * run counts (that week's, or for run 2 everything unclaimed so far). A week with outside revenue of $200 or more
 * buys all of that revenue instead of 10% of the fees.
 */
export function planBurn(rows, feesUsd) {
  if (!(feesUsd >= 0)) throw new Error("Trading fees must be a number of USD, 0 or more.");
  const revenue = rows.reduce((s, r) => s + r.usd, 0);
  const basis = revenue >= REVENUE_THRESHOLD_USD ? "revenue" : "fees";
  const buyUsd = basis === "revenue" ? revenue * REVENUE_SHARE : feesUsd * FEE_SHARE;
  return { calls: rows.length, revenueUsd: round6(revenue), feesUsd: round6(feesUsd), basis, buyUsd: round6(buyUsd), burnUsd: round6(buyUsd), rebateUsd: 0, rebates: [], carryOut: {} };
}

/**
 * Rebates owed under the first rule (run 1) for calls made before the switch: 20% of each payment back in
 * $SIRO. Added on top of a run, so the switch does not take back a rebate users were promised when they paid.
 */
export function addOwedRebates(plan, rows, carry = {}) {
  const old = planRun(rows, carry);
  return { ...plan, rebates: old.rebates, rebateUsd: old.rebateUsd, carryOut: {}, droppedCarry: old.carryOut, buyUsd: round6(plan.buyUsd + old.rebateUsd) };
}

/**
 * First rule (run 1), in USD. `carry` holds rebates owed from earlier runs that were too small to send, or owed to a
 * Solana payer with no EVM address yet. Everything owed this run is bought now; what waits is not bought yet.
 */
export function planRun(rows, carry = {}) {
  const paid = {};
  for (const r of rows) {
    const p = r.payer.startsWith("0x") ? r.payer.toLowerCase() : r.payer;
    paid[p] = (paid[p] ?? 0) + r.usd;
  }
  const revenue = Object.values(paid).reduce((s, v) => s + v, 0);
  const burnUsd = revenue * BUY_SHARE * BURN_SHARE;
  const rebates = [];
  const carryOut = {};
  for (const payer of new Set([...Object.keys(paid), ...Object.keys(carry)])) {
    const owed = (paid[payer] ?? 0) * BUY_SHARE * REBATE_SHARE + (carry[payer] ?? 0);
    if (owed >= MIN_REBATE_USD && evm(payer)) rebates.push({ payer, paidUsd: round6(paid[payer] ?? 0), rebateUsd: round6(owed) });
    else if (owed > 0) carryOut[payer] = round6(owed);
  }
  rebates.sort((a, b) => b.rebateUsd - a.rebateUsd);
  const rebateUsd = rebates.reduce((s, r) => s + r.rebateUsd, 0);
  return { calls: rows.length, revenueUsd: round6(revenue), burnUsd: round6(burnUsd), rebateUsd: round6(rebateUsd), buyUsd: round6(burnUsd + rebateUsd), rebates, carryOut };
}

/**
 * The newest `n` outside wallets that paid for Siro's own tools (EVM only), newest call first.
 * Used to pick who receives a treasury boost.
 */
export function lastPayers(rows, toolIds, n) {
  const out = [];
  for (const r of rows.slice().sort((a, b) => b.id - a.id)) {
    const p = r.payer.toLowerCase();
    if (r.status !== "confirmed" || !toolIds.has(r.resource) || TEAM.includes(p) || FUNDED.includes(p) || PARTNER_TEST.includes(p) || !evm(p) || out.includes(p)) continue;
    out.push(p);
    if (out.length === n) break;
  }
  return out;
}

/**
 * A boost on top of a run: extra USD from a team wallet, never counted as revenue. `burnShare` of it is burned
 * (0 by default) and the rest is shared equally by the given wallets (wallets that paid for calls, not holders).
 */
export function addBoost(plan, boostUsd, wallets, burnShare = 0, from = "team") {
  if (!(boostUsd > 0) || !wallets.length) throw new Error("A boost needs a positive amount and at least one wallet.");
  const burnUsd = round6(boostUsd * burnShare);
  const each = round6((boostUsd - burnUsd) / wallets.length);
  const rewards = wallets.map((payer) => ({ payer: payer.toLowerCase(), rewardUsd: each }));
  const rewardUsd = round6(each * wallets.length);
  return { ...plan, boost: { from, usd: round6(burnUsd + rewardUsd), burnUsd, rewardUsd, rewards }, buyUsd: round6(plan.buyUsd + burnUsd + rewardUsd) };
}

/** USD owed to each wallet this run, rebate and boost reward together, so each wallet gets one transfer. */
export function payouts(plan) {
  const owed = {};
  for (const r of plan.rebates) owed[r.payer] = (owed[r.payer] ?? 0) + r.rebateUsd;
  for (const r of plan.boost?.rewards ?? []) owed[r.payer] = (owed[r.payer] ?? 0) + r.rewardUsd;
  return Object.entries(owed).map(([payer, usd]) => ({ payer, usd: round6(usd) }));
}

/** Splits the $SIRO a run bought (in wei) between the burn and each rebate, by their USD share. */
export function splitSiro(boughtWei, plan) {
  if (plan.buyUsd <= 0) return { burnWei: 0n, rebates: [], payouts: [] };
  // Exact ratio of micro-dollars, so a share like 2.6 of 12 is not rounded to six places first.
  const total = BigInt(Math.round(plan.buyUsd * 1e6));
  const part = (usd) => (boughtWei * BigInt(Math.round(usd * 1e6))) / total;
  const rebates = plan.rebates.map((r) => ({ ...r, siroWei: part(r.rebateUsd) }));
  const sends = payouts(plan).map((p) => ({ ...p, siroWei: part(p.usd) }));
  // The burn takes whatever rounding leaves, so the whole buy is accounted for.
  const burnWei = boughtWei - sends.reduce((s, r) => s + r.siroWei, 0n);
  return { burnWei, rebates, payouts: sends };
}
