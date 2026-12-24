// Paying by burning $SIRO (shared/siropay.ts has the rules). The worker keeps a per-minute price log, hands out a
// quote when a client asks with x-siro-pay: siro, and checks the burn on-chain before running the tool.
//
// Off unless SIRO_PAY is "team" (Siro's own wallets only, for testing) or "on". The dollars behind these calls
// come from a weekly budget (SIRO_PAY_WEEKLY_USD), funded from the share of $SIRO trading fees that used to buy
// and burn: instead of Siro buying $SIRO to burn, the payer burns it and Siro covers the model's cost.
import { getAddress, type Hex } from "viem";
import { ROUTER, type Resource } from "../shared/catalog";
import {
  BURN_ADDRESS,
  MAX_TOOL_USD,
  NETWORK,
  QUOTE_SECONDS,
  LATE_SECONDS,
  RETRY_SECONDS,
  SCHEME,
  SIRO_TOKEN,
  WINDOW_SECONDS,
  burnMessage,
  guardPrice,
  quoteAmount,
  readSiroPrice,
  weekStart,
  type BurnProof,
  type BurnQuote,
} from "../shared/siropay";
import { client } from "./onchain";
import { PROOF_PAYERS } from "./proof";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** Per wallet per UTC day, on the server side too. The CLI and the browser keep their own, smaller caps. */
export const WALLET_DAILY_USD = 1;

export type Mode = "off" | "team" | "on";
export const modeOf = (env: Env): Mode => (env.SIRO_PAY === "on" ? "on" : env.SIRO_PAY === "team" ? "team" : "off");
const weeklyUsd = (env: Env) => Math.max(0, Number(env.SIRO_PAY_WEEKLY_USD) || 0);

/** Phase 1: cheap tools only, never the router (its price follows the model it picks) and never a slow render. */
export const eligible = (r: Resource) => r.id !== ROUTER.id && !r.slow && Number(r.price) <= MAX_TOOL_USD;

// ---- Price log ----

/** Called every minute from the cron: one price sample, and old samples and stale quotes cleared. */
export async function samplePrice(env: Env) {
  if (modeOf(env) === "off") return;
  const now = Math.floor(Date.now() / 1000);
  const p = await readSiroPrice(client(env, "robinhood"));
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO siro_price (at, siro_usd, eth_usd, depth_usd) VALUES (?1, ?2, ?3, ?4)").bind(now, p.siroUsd, p.ethUsd, p.depthUsd),
    env.DB.prepare("DELETE FROM siro_price WHERE at < ?1").bind(now - 4 * WINDOW_SECONDS),
    // A quote nobody burned for is dropped an hour after it expired; one with a burn stays for its retry window.
    env.DB.prepare("DELETE FROM burn_quotes WHERE state = 'open' AND tx IS NULL AND expires < ?1").bind(now - RETRY_SECONDS),
  ]);
}

async function windowPrices(env: Env, now: number): Promise<number[]> {
  const rows = await env.DB.prepare("SELECT siro_usd AS p FROM siro_price WHERE at > ?1").bind(now - WINDOW_SECONDS).all<{ p: number }>();
  return rows.results.map((r) => r.p);
}

// ---- Budget ----

export async function budget(env: Env, now = Math.floor(Date.now() / 1000)) {
  const row = await env.DB.prepare("SELECT COALESCE(SUM(amount), 0) AS spent, COUNT(*) AS calls FROM settlements WHERE asset = 'SIRO' AND at >= ?1")
    .bind(weekStart(now))
    .first<{ spent: number; calls: number }>();
  const weekly = weeklyUsd(env);
  const spent = (row?.spent ?? 0) / 1e6;
  return { weeklyUsd: weekly, spentUsd: spent, leftUsd: Math.max(0, weekly - spent), calls: row?.calls ?? 0, resetsAt: weekStart(now) + 7 * 86400 };
}

async function walletToday(env: Env, payer: string, now: number) {
  const row = await env.DB.prepare("SELECT COALESCE(SUM(amount), 0) AS spent FROM settlements WHERE asset = 'SIRO' AND lower(payer) = ?1 AND at >= ?2")
    .bind(payer.toLowerCase(), now - (now % 86400))
    .first<{ spent: number }>();
  return (row?.spent ?? 0) / 1e6;
}

// ---- Quotes ----

export type Off = { off: string; message: string };

/** Who may get a $SIRO quote right now, before any price is read. */
export async function openFor(env: Env, payer: string | null, usd: number, now = Math.floor(Date.now() / 1000)): Promise<Off | null> {
  const mode = modeOf(env);
  if (mode === "off") return { off: "off", message: "Paying with $SIRO is not switched on." };
  if (!payer) return { off: "no_payer", message: "Name the paying wallet in x-siro-payer: the burn must come from it." };
  if (mode === "team" && !PROOF_PAYERS.has(payer.toLowerCase())) return { off: "testing", message: "Paying with $SIRO is in testing with Siro's own wallets. Pay in USDG or USDC for now." };
  const b = await budget(env, now);
  if (b.leftUsd + 1e-9 < usd) return { off: "budget_used", message: `This week's budget for $SIRO payments is used. It resets at ${new Date(b.resetsAt * 1000).toISOString()}. Pay in USDG or USDC meanwhile.` };
  if ((await walletToday(env, payer, now)) + usd > WALLET_DAILY_USD + 1e-9) return { off: "wallet_daily", message: `This wallet has paid $${WALLET_DAILY_USD} in $SIRO today. Pay in USDG or USDC, or wait until 00:00 UTC.` };
  return null;
}

const randomId = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** A uniform tag in [0, TAG): 30 random bits, drawn again when they land at 1e9 or above (no modulo, so no bias). */
function randomTag(): bigint {
  for (;;) {
    const v = crypto.getRandomValues(new Uint32Array(1))[0] & 0x3fffffff;
    if (v < 1_000_000_000) return BigInt(v);
  }
}

/** A $SIRO quote for this tool and payer, or why there is none. The payer was already checked with openFor. */
export async function makeQuote(env: Env, r: Resource, usdUnits: bigint, payer: string): Promise<BurnQuote | Off> {
  if (!eligible(r)) return { off: "not_eligible", message: `${r.name} is not payable in $SIRO yet. For now it covers tools at $${MAX_TOOL_USD} or less.` };
  const now = Math.floor(Date.now() / 1000);
  let price;
  try {
    price = guardPrice(await readSiroPrice(client(env, "robinhood")), await windowPrices(env, now));
  } catch {
    return { off: "no_price", message: "The $SIRO price could not be read from the chain just now. Pay in USDG or USDC, or try again." };
  }
  if (!price.ok) {
    const why = { no_samples: "Not enough recent price readings yet.", drift: "The $SIRO price moved more than 15% from its 30-minute average.", thin_pool: "The $SIRO pool is too thin to price a payment safely." }[price.reason];
    return { off: price.reason, message: `${why} Paying with $SIRO is paused until it settles; USDG and USDC work as usual.` };
  }
  for (let i = 0; i < 3; i++) {
    const id = randomId();
    const amount = quoteAmount(usdUnits, price.priceUsd, randomTag());
    const expires = now + QUOTE_SECONDS;
    try {
      await env.DB.prepare("INSERT INTO burn_quotes (id, resource, payer, usd, siro_wei, price, created, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
        .bind(id, r.id, payer.toLowerCase(), Number(usdUnits), amount.toString(), price.priceUsd, now, expires)
        .run();
    } catch {
      continue; // the same amount was quoted before: draw another tag
    }
    return {
      scheme: SCHEME,
      network: NETWORK,
      quote: id,
      token: SIRO_TOKEN,
      to: BURN_ADDRESS,
      amount: amount.toString(),
      usd: Number(usdUnits) / 1e6,
      priceUsd: price.priceUsd,
      expires,
      retryUntilSeconds: RETRY_SECONDS,
      message: "Send exactly this amount of $SIRO to the dead address from the paying wallet before the quote expires, then repeat the call with x-siro-burn: base64 of { quote, tx, signature }, the signature over burnMessage(quote, tx).",
    };
  }
  return { off: "busy", message: "Could not make a $SIRO quote just now. Try again." };
}

// ---- Checking a burn ----

type QuoteRow = { id: string; resource: string; payer: string; usd: number; siro_wei: string; price: number; created: number; expires: number; tx: string | null; state: string };
export type Checked = { ok: true; quote: QuoteRow; payer: string } | { ok: false; status: 400 | 402 | 403 | 404 | 409; code: string; message: string };

const no = (status: 400 | 402 | 403 | 404 | 409, code: string, message: string): Checked => ({ ok: false, status, code, message });

/**
 * Checks the burn behind a proof and claims its quote for this call. On success the quote is "running": call
 * settleBurn(…, true) after the tool returned, or settleBurn(…, false) to keep the burn for a retry.
 */
export async function checkBurn(env: Env, r: Resource, proof: BurnProof): Promise<Checked> {
  const q = await env.DB.prepare("SELECT * FROM burn_quotes WHERE id = ?1").bind(proof.quote).first<QuoteRow>();
  if (!q) return no(404, "unknown_quote", "No $SIRO quote with this id. Ask for a new one with x-siro-pay: siro.");
  if (q.resource !== r.id) return no(400, "wrong_tool", `This $SIRO quote is for ${q.resource}, not ${r.id}.`);
  if (q.state === "used") return no(409, "burn_used", "This burn already paid for a call.");
  if (q.tx && q.tx !== proof.tx) return no(409, "other_burn", "This quote was already paid with another burn.");
  const now = Math.floor(Date.now() / 1000);
  if (now > q.expires + RETRY_SECONDS) return no(402, "burn_expired", "This burn is past its retry window.");

  const c = client(env, "robinhood");
  const receipt = await c.getTransactionReceipt({ hash: proof.tx }).catch(() => null);
  if (!receipt) return no(409, "burn_not_found", "The burn transaction is not on Robinhood Chain yet. Wait for it to be mined, then send the same header again.");
  if (receipt.status !== "success") return no(402, "burn_reverted", "The burn transaction reverted. Nothing was burned.");
  const log = receipt.logs.find(
    (l) =>
      l.address.toLowerCase() === SIRO_TOKEN.toLowerCase() &&
      l.topics[0] === TRANSFER &&
      l.topics[2] !== undefined &&
      `0x${l.topics[2].slice(26)}`.toLowerCase() === BURN_ADDRESS.toLowerCase() &&
      BigInt(l.data) === BigInt(q.siro_wei),
  );
  if (!log) return no(402, "burn_mismatch", `The transaction does not burn exactly ${q.siro_wei} wei of $SIRO to the dead address.`);
  const from = getAddress(`0x${log.topics[1]!.slice(26)}`);
  if (from.toLowerCase() !== q.payer) return no(403, "not_payer", "The burn came from another wallet than the one the quote was made for.");
  const block = await c.getBlock({ blockNumber: receipt.blockNumber }).catch(() => null);
  if (!block) return no(409, "burn_not_found", "Could not read the burn's block. Send the same header again.");
  const at = Number(block.timestamp);
  if (at > q.expires + LATE_SECONDS) return no(402, "burn_late", "The burn was mined after the quote expired. It was not used; ask for a new quote next time before burning.");
  const signed = await c.verifyMessage({ address: from, message: burnMessage(q.id, proof.tx), signature: proof.signature as Hex }).catch(() => false);
  if (!signed) return no(403, "bad_signature", "The signature is not from the wallet that burned.");

  try {
    const res = await env.DB.prepare("UPDATE burn_quotes SET tx = ?1, state = 'running' WHERE id = ?2 AND state = 'open' AND (tx IS NULL OR tx = ?1)").bind(proof.tx, q.id).run();
    if (!res.meta.changes) return no(409, "burn_busy", "This burn is paying for a call right now.");
  } catch {
    return no(409, "burn_used", "This burn transaction already paid for another quote.");
  }
  return { ok: true, quote: { ...q, tx: proof.tx }, payer: from };
}

/** After the call: used for good, or back to open so the same burn can pay a retry of the same tool. */
export async function settleBurn(env: Env, quoteId: string, ok: boolean) {
  const q = ok
    ? env.DB.prepare("UPDATE burn_quotes SET state = 'used', used_at = ?2 WHERE id = ?1").bind(quoteId, Math.floor(Date.now() / 1000))
    : env.DB.prepare("UPDATE burn_quotes SET state = 'open' WHERE id = ?1").bind(quoteId);
  await q.run();
}

// ---- Public page ----

/** GET /api/siro-pay: is it on, for whom, the price it would use, this week's budget, and every burn it took. */
export async function siroPayInfo(env: Env, payer: string | null) {
  const now = Math.floor(Date.now() / 1000);
  const b = await budget(env, now);
  const totals = await env.DB.prepare("SELECT COUNT(*) AS calls, COALESCE(SUM(amount), 0) AS usd, COUNT(DISTINCT lower(payer)) AS payers FROM settlements WHERE asset = 'SIRO'").first<{ calls: number; usd: number; payers: number }>();
  const burns = await env.DB.prepare("SELECT resource, payer, amount, siro_wei AS siroWei, tx, at FROM settlements WHERE asset = 'SIRO' ORDER BY at DESC LIMIT 100").all<{ resource: string; payer: string; amount: number; siroWei: string; tx: string; at: number }>();
  const wei = burns.results.reduce((a, r) => a + BigInt(r.siroWei ?? "0"), 0n);
  let price: unknown = null;
  if (modeOf(env) !== "off") {
    try {
      const now0 = await readSiroPrice(client(env, "robinhood"));
      const g = guardPrice(now0, await windowPrices(env, now));
      price = { siroUsd: now0.siroUsd, poolDepthUsd: Math.round(now0.depthUsd), quoting: g.ok ? { priceUsd: g.priceUsd } : { paused: g.reason } };
    } catch {
      price = { error: "price read failed" };
    }
  }
  const forPayer = payer ? await openFor(env, payer, 0.001, now) : null;
  return {
    mode: modeOf(env),
    about: "Pay for a tool by burning $SIRO from your own wallet. Siro never holds the tokens. Ask any /v1 tool with headers x-siro-pay: siro and x-siro-payer: <your address>; the 402 answer carries a quote under siro.burn.",
    rules: { maxToolUsd: MAX_TOOL_USD, walletDailyUsd: WALLET_DAILY_USD, quoteSeconds: QUOTE_SECONDS, retrySeconds: RETRY_SECONDS, burnTo: BURN_ADDRESS, token: SIRO_TOKEN, network: NETWORK, price: "lower of the on-chain price now and its 30-minute average; paused when they differ by more than 15% or the pool holds under $3,000", countsAsRevenue: false },
    budget: b,
    price,
    ...(payer ? { payer: { address: payer, offered: !forPayer, ...(forPayer ? { reason: forPayer.off, message: forPayer.message } : {}) } } : {}),
    totals: { calls: totals?.calls ?? 0, usd: (totals?.usd ?? 0) / 1e6, payers: totals?.payers ?? 0, siroBurnedInLast100: (Number(wei) / 1e18).toString() },
    burns: burns.results.map((r) => ({ resource: r.resource, payer: r.payer, usd: r.amount / 1e6, siro: (Number(BigInt(r.siroWei ?? "0")) / 1e18).toString(), tx: r.tx, at: r.at })),
  };
}
