#!/usr/bin/env node
// Weekly buyback and burn of $SIRO, every Sunday at 15:00 UTC. The rule is in tools/buyback-core.mjs.
// Nothing here signs or sends: the owner swaps, burns and sends the rebates from the treasury, and this script
// checks each transaction on Robinhood Chain before writing it to public/burns.json (served at /api/burns).
//
//   node tools/buyback.mjs plan --fees <usd>     USD to buy and burn: 10% of the week's $SIRO trading fees, or all of
//                                                outside revenue when that reaches $200; saves it as pending
//        [--owed-rebates]                        also pay the first rule's rebates for calls made before the switch
//        [--fees-tx <claimTx>]                   the fee claim on Robinhood Chain, listed with the run
//   node tools/buyback.mjs plan --total 100 --reward-last 8
//                                                a team wallet adds what makes the buy $100, shared
//                                                equally by the 8 newest outside payers (--boost-burn 0.6 burns part). Listed apart from revenue.
//   node tools/buyback.mjs split <siroBought>    after the swap: how much $SIRO to burn and to send each payer
//   node tools/buyback.mjs record <buyTx> <burnTx> [rebateTx ...]   check all of them, then append the run
import { readFileSync, writeFileSync } from "node:fs";
import { addBoost, addOwedRebates, countable, lastPayers, payouts, planBurn, splitSiro } from "./buyback-core.mjs";

const SITE = "https://siroagent.com";
const RPC = "https://robinhood.drpc.org";
const SIRO = "0x4471866fee3309c542386ff2a2ffa755e8298497";
const DEAD = "0x000000000000000000000000000000000000dead";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BOOK = new URL("../public/burns.json", import.meta.url);

const book = () => JSON.parse(readFileSync(BOOK, "utf8"));
const save = (b) => writeFileSync(BOOK, JSON.stringify(b, null, 2) + "\n");
const fmt = (wei) => (Number(wei / 10n ** 12n) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
const toWei = (siro) => {
  const [i, f = ""] = String(siro).replace(/,/g, "").split(".");
  return BigInt(i) * 10n ** 18n + BigInt((f + "0".repeat(18)).slice(0, 18) || "0");
};

async function ledgerRows() {
  const rows = [];
  let before = "";
  for (;;) {
    const d = await (await fetch(`${SITE}/api/ledger?limit=500${before}`)).json();
    rows.push(...d.rows);
    if (d.rows.length < 500) return rows;
    before = `&before=${d.rows.at(-1).at}`;
  }
}

async function plan(args) {
  const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const b = book();
  const last = b.runs.at(-1);
  const lastId = last?.toId ?? b.startAfterId;
  const ids = new Set((await (await fetch(`${SITE}/v1/resources`)).json()).data.map((r) => r.id));
  ids.add("llm-auto");
  const all = await ledgerRows();
  const rows = countable(all, ids, lastId);
  if (opt("--fees") === undefined) throw new Error("usage: plan --fees <USD of $SIRO trading fees this run counts>");
  let p = planBurn(rows, Number(opt("--fees")));
  if (args.includes("--owed-rebates")) p = addOwedRebates(p, rows, last?.carryOut ?? {});
  if (opt("--fees-tx")) p.feesTx = opt("--fees-tx");
  if (opt("--total")) p = addBoost(p, Number(opt("--total")) - p.buyUsd, lastPayers(all, ids, Number(opt("--reward-last") ?? 8)), Number(opt("--boost-burn") ?? 0), opt("--from") ?? "team");
  const toId = Math.max(lastId, ...rows.map((r) => r.id));
  b.pending = { fromId: lastId + 1, toId, ...p };
  save(b);
  console.log(`Ledger ids ${lastId + 1}..${toId}: ${p.calls} calls outside the team, revenue $${p.revenueUsd.toFixed(4)}`);
  console.log(p.basis === "revenue" ? `Revenue reached $200: buy and burn all of it, $${p.burnUsd.toFixed(4)}` : `Trading fees $${p.feesUsd.toFixed(4)}: buy and burn 10%, $${p.burnUsd.toFixed(4)}`);
  if (p.rebates.length) console.log(`Plus rebates owed under the first rule: $${p.rebateUsd.toFixed(4)} to ${p.rebates.length} wallets (buy $${p.buyUsd.toFixed(4)} in all)`);
  for (const r of p.rebates) console.log(`  ${r.payer}  paid $${r.paidUsd.toFixed(4)}  rebate $${r.rebateUsd.toFixed(4)}`);
  if (p.boost) {
    console.log(`Boost from ${p.boost.from} $${p.boost.usd.toFixed(4)} (not revenue): burn $${p.boost.burnUsd.toFixed(4)}, $${p.boost.rewards[0].rewardUsd.toFixed(4)} each to the ${p.boost.rewards.length} newest payers`);
    for (const r of p.boost.rewards) console.log(`  ${r.payer}`);
    console.log(`Total buy $${p.buyUsd.toFixed(4)}`);
  }
  const dropped = Object.entries(p.droppedCarry ?? {});
  if (dropped.length) console.log(`Under $0.01 or no EVM address, not sent (the rebate ends here): ${dropped.map(([a, v]) => `${a.slice(0, 8)} $${v}`).join(", ")}`);
  console.log(`\n1. Swap $${p.buyUsd.toFixed(4)} from the treasury for $SIRO on Pons (SIRO/WETH).`);
  console.log(`2. node tools/buyback.mjs split <$SIRO received>`);
}

function split(siro) {
  const b = book();
  if (!b.pending) throw new Error("Run plan first.");
  const s = splitSiro(toWei(siro), b.pending);
  console.log(`Burn: send ${fmt(s.burnWei)} $SIRO to ${DEAD}`);
  for (const r of s.payouts) console.log(`Send ${fmt(r.siroWei)} $SIRO to ${r.payer}`);
  console.log(`\nThen: node tools/buyback.mjs record <buyTx> <burnTx> <sendTx ...>`);
}

const rpc = async (method, params) => {
  const d = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (d.error) throw new Error(JSON.stringify(d.error));
  return d.result;
};
const siroTransfers = (receipt) =>
  receipt.logs
    .filter((l) => l.address.toLowerCase() === SIRO && l.topics[0] === TRANSFER)
    .map((l) => ({ from: `0x${l.topics[1].slice(26)}`, to: `0x${l.topics[2].slice(26)}`, wei: BigInt(l.data) }));

async function record(buyTx, burnTx, ...rebateTxs) {
  const hash = /^0x[0-9a-f]{64}$/i;
  if (![buyTx, burnTx, ...rebateTxs].every((t) => hash.test(t ?? ""))) throw new Error("usage: record <buyTx> <burnTx> [rebateTx ...]");
  const b = book();
  const p = b.pending;
  if (!p) throw new Error("Run plan first.");
  const receipts = await Promise.all([buyTx, burnTx, ...rebateTxs].map((t) => rpc("eth_getTransactionReceipt", [t])));
  if (receipts.some((r) => r?.status !== "0x1")) throw new Error("Every transaction must be mined and successful on Robinhood Chain.");
  const [buy, burn, ...rebateReceipts] = receipts;
  const bought = siroTransfers(buy).filter((t) => t.to === buy.from.toLowerCase()).reduce((s, t) => s + t.wei, 0n);
  if (bought === 0n) throw new Error("The buy transaction brings no $SIRO to the wallet that sent it.");
  const burned = siroTransfers(burn).filter((t) => t.to === DEAD).reduce((s, t) => s + t.wei, 0n);
  if (burned === 0n) throw new Error("The burn transaction sends no $SIRO to 0x…dEaD.");
  const sent = {};
  const owed = payouts(p);
  rebateReceipts.forEach((r, i) => {
    for (const t of siroTransfers(r)) if (owed.some((x) => x.payer === t.to)) sent[t.to] = { wei: (sent[t.to]?.wei ?? 0n) + t.wei, tx: rebateTxs[i] };
  });
  const missing = owed.filter((r) => !sent[r.payer]).map((r) => r.payer);
  if (missing.length) throw new Error(`No rebate found for: ${missing.join(", ")}`);
  const { pending, ...rest } = b;
  const run = {
    at: new Date().toISOString(),
    fromId: p.fromId,
    toId: p.toId,
    calls: p.calls,
    revenueUsd: p.revenueUsd,
    buyUsd: p.buyUsd,
    burnUsd: p.burnUsd,
    rebateUsd: p.rebateUsd,
    ...(p.basis ? { rule: 2, basis: p.basis, feesUsd: p.feesUsd } : {}),
    ...(p.feesTx ? { feesTx: p.feesTx } : {}),
    siroBought: fmt(bought),
    siroBurned: fmt(burned),
    buyTx,
    burnTx,
    rebates: p.rebates.map((r) => ({ ...r, tx: sent[r.payer].tx })),
    ...(p.boost ? { boost: p.boost } : {}),
    // One transfer per wallet: its rebate and any boost reward together.
    sent: owed.map((o) => ({ payer: o.payer, usd: o.usd, siro: fmt(sent[o.payer].wei), tx: sent[o.payer].tx })),
    carryOut: p.carryOut,
  };
  save({ ...rest, runs: [...b.runs, run] });
  console.log("recorded", run);
  console.log("\nCommit public/burns.json and deploy, so /api/burns shows the run.");
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "plan") await plan(args);
else if (cmd === "split") split(args[0] ?? "");
else if (cmd === "record") await record(...args);
else console.log("usage: node tools/buyback.mjs plan --fees <usd> [--owed-rebates] | split <siroBought> | record <buyTx> <burnTx> [rebateTx ...]");
