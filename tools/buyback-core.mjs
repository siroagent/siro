// The weekly buyback rule as plain arithmetic, so it can be tested and checked by anyone against /api/ledger.
//
// Half of what wallets outside the team paid for Siro's own tools buys $SIRO. Of that half, 60% is burned and
// 40% goes back to the wallets that paid, in proportion to what each one paid: a usage rebate of 20% of every
// payment, in $SIRO. Holding $SIRO earns nothing here; only paying for a call does.

export const TEAM = ["0x77875ca3e5077493d8b2d4f273d7d4a740da70ad", "0xa6f3f0702ccc817436983e78250df00b28d4ba17"];
// Wallets Siro paid (the MVA field test, 4 Dec 2026): their calls are Siro's own money coming back.
export const FUNDED = ["0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a", "0x3af7e56541264df9059a43cfd8e9e205bc7e56b4"];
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
    return r.id > lastId && r.status === "confirmed" && toolIds.has(r.resource) && !TEAM.includes(payer) && !FUNDED.includes(payer);
  });
}

/**
 * One run in USD. `carry` holds rebates owed from earlier runs that were too small to send, or owed to a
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

/** Splits the $SIRO a run bought (in wei) between the burn and each rebate, by their USD share. */
export function splitSiro(boughtWei, plan) {
  if (plan.buyUsd <= 0) return { burnWei: 0n, rebates: [] };
  const scale = 1_000_000n;
  const part = (usd) => (boughtWei * BigInt(Math.round((usd / plan.buyUsd) * 1e6))) / scale;
  const rebates = plan.rebates.map((r) => ({ ...r, siroWei: part(r.rebateUsd) }));
  // The burn takes whatever rounding leaves, so the whole buy is accounted for.
  const burnWei = boughtWei - rebates.reduce((s, r) => s + r.siroWei, 0n);
  return { burnWei, rebates };
}
