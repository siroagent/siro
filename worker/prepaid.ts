// Prepaid balance for robots registered on Robinhood Chain. A robot pays from a smart account, where one transfer
// costs more gas than a cheap call, so it sends USDG to the treasury once, claims the transfer with a signature, and
// each call then takes the tool's price from that balance.
//
// Off unless PREPAID is "team" (Siro's own wallets and PREPAID_TESTERS, for testing) or "on".
import { encodeEventTopics, getAddress, hashMessage, parseAbi, recoverMessageAddress, type Hex } from "viem";
import { toUnits, type Resource } from "../shared/catalog";
import { MAX_EXPIRY_SECONDS, PREPAID_TOOLS, TOPUP_MAX_AGE_SECONDS, callMessage, decodeBalanceProof, isAccount, isSignature, topupMessage } from "../shared/prepaid";
import { Fail } from "./fail";
import { client } from "./onchain";
import { PROOF_PAYERS } from "./proof";

const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
/** Which accounts are registered robots, and whether the operator has frozen one. */
export const MACHINE_REGISTRY = "0x45a173603b6b71b307ccf709bd0fb0723f715b31";
/** A call still "running" after this long lost its worker, so its price goes back to the balance. */
const STUCK_SECONDS = 900;

const registryAbi = parseAbi(["function machineIdOf(address) view returns (bytes32)", "function isFrozen(bytes32) view returns (bool)"]);
const accountAbi = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);
const VALID = "0x1626ba7e";
const events = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)", "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)"]);
const TRANSFER = encodeEventTopics({ abi: events, eventName: "Transfer" })[0];
const AUTHORIZED = encodeEventTopics({ abi: events, eventName: "AuthorizationUsed" })[0];

const now = () => Math.floor(Date.now() / 1000);
const usd = (units: number) => units / 1e6;
const addressIn = (topic: Hex | undefined) => (topic ? `0x${topic.slice(26)}`.toLowerCase() : "");
const unavailable = () => new Fail(503, "chain_unavailable", "Robinhood Chain did not answer, so the account could not be checked. Nothing was taken from the balance. Try again.");

export const sha256Hex = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

const modeOf = (env: Env) => (env.PREPAID === "on" ? "on" : env.PREPAID === "team" ? "team" : "off");
const isTester = (env: Env, account: string) => PROOF_PAYERS.has(account) || (env.PREPAID_TESTERS ?? "").toLowerCase().split(",").some((a) => a.trim() === account);

/** Who may use a balance: in testing the listed accounts, after that every registered robot. */
function checkOpen(env: Env, account: string) {
  const mode = modeOf(env);
  if (mode === "off") throw new Fail(404, "not_open", "Prepaid balances are not switched on.");
  if (mode === "team" && !isTester(env, account)) throw new Fail(403, "testing", "Prepaid balances are in testing with a few accounts. Pay per call over x402 for now.");
}

/** Throws when the account is not a registered robot, or is frozen. Siro's own wallets may test without being registered. */
async function checkMachine(env: Env, account: string) {
  const c = client(env, "robinhood");
  let id: Hex, frozen: boolean;
  try {
    id = await c.readContract({ address: MACHINE_REGISTRY, abi: registryAbi, functionName: "machineIdOf", args: [getAddress(account)] });
    // The registry reverts on an unknown id, so zero is answered here.
    frozen = /^0x0+$/.test(id) ? false : await c.readContract({ address: MACHINE_REGISTRY, abi: registryAbi, functionName: "isFrozen", args: [id] });
  } catch {
    throw unavailable();
  }
  if (/^0x0+$/.test(id) && !PROOF_PAYERS.has(account)) throw new Fail(403, "not_registered", "This account is not in the machine registry on Robinhood Chain.");
  if (frozen) throw new Fail(403, "machine_frozen", "This machine is frozen in the registry, so its balance cannot be spent. The balance is kept.");
}

/**
 * A smart account answers for itself (ERC-1271) and gets the plain message hash: it wraps the hash in its own typed
 * data. Its owner's key alone must not pass, so a contract account is never checked with ecrecover.
 */
async function checkSignature(env: Env, account: string, message: string, signature: Hex) {
  const c = client(env, "robinhood");
  const address = getAddress(account);
  const code = await c.getCode({ address }).catch(() => {
    throw unavailable();
  });
  let ok: boolean;
  if (code && code !== "0x") {
    ok = await c
      .readContract({ address, abi: accountAbi, functionName: "isValidSignature", args: [hashMessage(message), signature] })
      .then((v) => v === VALID)
      .catch((e) => {
        // A contract that reverts, or has no such function, has refused the signature; anything else is the RPC failing.
        if (e?.name === "ContractFunctionExecutionError" && /revert|returned no data/i.test(String(e.shortMessage))) return false;
        throw unavailable();
      });
  } else {
    ok = await recoverMessageAddress({ message, signature }).then((a) => a.toLowerCase() === account, () => false);
  }
  if (!ok) throw new Fail(403, "bad_signature", "The signature is not from this account.");
}

/** 6-decimal USDG units. */
export const balanceOf = async (env: Env, account: string) =>
  (await env.DB.prepare("SELECT balance FROM prepaid_accounts WHERE account = ?1").bind(account).first<{ balance: number }>())?.balance ?? 0;

// ---- Top-ups ----

/** POST /v1/prepaid { account, tx, signature }: credits the USDG this account sent to the treasury in that transaction. */
export async function topUp(env: Env, body: unknown) {
  const b = (body ?? {}) as { account?: unknown; tx?: unknown; signature?: unknown };
  if (!isAccount(b.account)) throw new Fail(400, "invalid_account", "account must be the 0x address that sent the USDG.");
  if (typeof b.tx !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(b.tx)) throw new Fail(400, "invalid_tx", "tx must be a transaction hash.");
  if (!isSignature(b.signature)) throw new Fail(400, "invalid_signature", "signature must be the 0x hex signature of the top-up message.");
  const account = b.account.toLowerCase();
  const tx = b.tx.toLowerCase() as Hex;
  checkOpen(env, account);

  const c = client(env, "robinhood");
  const receipt = await c.getTransactionReceipt({ hash: tx }).catch((e) => {
    if (e?.name === "TransactionReceiptNotFoundError") return null;
    throw unavailable();
  });
  if (!receipt) throw new Fail(409, "tx_not_found", "This transaction is not on Robinhood Chain yet. Wait for it to be mined, then send the same request again.");
  if (receipt.status !== "success") throw new Fail(422, "tx_reverted", "This transaction reverted, so no USDG moved.");
  const logs = receipt.logs.filter((l) => l.address.toLowerCase() === USDG);
  // The sender is read from the transfer itself: a smart account's transaction is sent by a bundler.
  const amount = logs
    .filter((l) => l.topics[0] === TRANSFER && addressIn(l.topics[1]) === account && addressIn(l.topics[2]) === env.TREASURY.toLowerCase())
    .reduce((sum, l) => sum + BigInt(l.data), 0n);
  if (amount <= 0n) throw new Fail(422, "no_transfer", "This transaction sends no USDG from this account to Siro's treasury.");
  // An x402 payment is the same transfer, and it already paid for a call.
  const paidACall = logs.some((l) => l.topics[0] === AUTHORIZED && addressIn(l.topics[1]) === account) || !!(await env.DB.prepare("SELECT 1 AS x FROM settlements WHERE lower(tx) = ?1 LIMIT 1").bind(tx).first());
  if (paidACall) throw new Fail(409, "already_spent", "This transaction was an x402 payment for a call. Top up with a plain USDG transfer.");
  const block = await c.getBlock({ blockNumber: receipt.blockNumber }).catch(() => {
    throw unavailable();
  });
  if (now() - Number(block.timestamp) > TOPUP_MAX_AGE_SECONDS) throw new Fail(422, "too_old", "This transfer is more than 7 days old.");
  await checkMachine(env, account);
  await checkSignature(env, account, topupMessage(account, tx), b.signature);

  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO prepaid_topups (tx, account, amount, at) VALUES (?1, ?2, ?3, ?4)").bind(tx, account, Number(amount), now()),
      env.DB.prepare("INSERT INTO prepaid_accounts (account, balance) VALUES (?1, ?2) ON CONFLICT (account) DO UPDATE SET balance = balance + excluded.balance").bind(account, Number(amount)),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) throw new Fail(409, "already_credited", "This transfer is already in the balance. A transfer counts once.");
    throw e;
  }
  return { account, tx, creditedUsd: usd(Number(amount)), balanceUsd: usd(await balanceOf(env, account)) };
}

// ---- Calls ----

export type Taken = { id: number; account: string; amount: number };

/** Checks a signed call and takes the tool's price from the balance. Follow with finishCall or refundCall. */
export async function takeFromBalance(env: Env, r: Resource, header: string, body: string): Promise<Taken> {
  const p = decodeBalanceProof(header);
  if (!p) throw new Fail(400, "invalid_balance_header", "x-siro-balance must be base64 JSON { account, nonce, expires, signature }.");
  checkOpen(env, p.account);
  if (!PREPAID_TOOLS.includes(r.id)) throw new Fail(400, "not_prepaid", `${r.name} cannot be paid from a balance yet. It works for ${PREPAID_TOOLS.join(", ")}.`);
  const t = now();
  if (p.expires <= t) throw new Fail(403, "expired", "This signed call has expired. Sign a new one.");
  if (p.expires > t + MAX_EXPIRY_SECONDS) throw new Fail(400, "expires_too_far", `expires can be at most ${MAX_EXPIRY_SECONDS} seconds ahead.`);
  const amount = Number(toUnits(r.price));
  const low = async () => new Fail(403, "balance_low", `${r.name} costs $${usd(amount)} and this account's balance is $${usd(await balanceOf(env, p.account))}. Top up first.`);
  // Before any chain read: a stranger's request stops here.
  if ((await balanceOf(env, p.account)) < amount) throw await low();

  await checkSignature(env, p.account, callMessage({ account: p.account, tool: r.id, bodySha256: await sha256Hex(body), nonce: p.nonce, expires: p.expires }), p.signature);
  await checkMachine(env, p.account);

  // One transaction: the nonce is written only if the balance covers the price, and both happen or neither does.
  try {
    const [call] = await env.DB.batch([
      env.DB.prepare("INSERT INTO prepaid_calls (account, nonce, resource, amount, at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM prepaid_accounts WHERE account = ?1 AND balance >= ?4)").bind(p.account, p.nonce, r.id, amount, t),
      env.DB.prepare("UPDATE prepaid_accounts SET balance = balance - ?2 WHERE account = ?1 AND balance >= ?2").bind(p.account, amount),
    ]);
    if (!call.meta.changes) throw await low();
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) throw new Fail(409, "nonce_used", "This signed call was already used. Sign a new one with a new nonce.");
    throw e;
  }
  const row = await env.DB.prepare("SELECT id FROM prepaid_calls WHERE account = ?1 AND nonce = ?2").bind(p.account, p.nonce).first<{ id: number }>();
  return { id: row!.id, account: p.account, amount };
}

export async function finishCall(env: Env, id: number, x: { ms: number; cost: number | null; resultSha: string }) {
  await env.DB.prepare("UPDATE prepaid_calls SET state = 'done', ms = ?2, cost = ?3, result_sha = ?4 WHERE id = ?1 AND state = 'running'").bind(id, x.ms, x.cost, x.resultSha).run();
}

/** Puts a call's price back, once: only a call that is still running is refunded. */
export async function refundCall(env: Env, id: number) {
  await env.DB.batch([
    env.DB.prepare("UPDATE prepaid_accounts SET balance = balance + (SELECT amount FROM prepaid_calls WHERE id = ?1) WHERE account = (SELECT account FROM prepaid_calls WHERE id = ?1 AND state = 'running')").bind(id),
    env.DB.prepare("UPDATE prepaid_calls SET state = 'refunded' WHERE id = ?1 AND state = 'running'").bind(id),
  ]);
}

/** Every minute: calls whose worker died get their price back. */
export async function refundStuck(env: Env) {
  if (modeOf(env) === "off") return;
  const rows = await env.DB.prepare("SELECT id FROM prepaid_calls WHERE state = 'running' AND at < ?1 LIMIT 50").bind(now() - STUCK_SECONDS).all<{ id: number }>();
  for (const { id } of rows.results) await refundCall(env, id);
}

// ---- Public record ----

/** GET /v1/prepaid/:account: the balance, and every top-up and call behind it. */
export async function accountInfo(env: Env, raw: string) {
  if (modeOf(env) === "off") throw new Fail(404, "not_open", "Prepaid balances are not switched on.");
  if (!isAccount(raw)) throw new Fail(400, "invalid_account", "account must be a 0x address.");
  const account = raw.toLowerCase();
  const topups = await env.DB.prepare("SELECT tx, amount, at FROM prepaid_topups WHERE account = ?1 ORDER BY at DESC LIMIT 100").bind(account).all<{ tx: string; amount: number; at: number }>();
  const calls = await env.DB.prepare("SELECT resource, amount, state, at, ms, result_sha AS resultSha256 FROM prepaid_calls WHERE account = ?1 ORDER BY id DESC LIMIT 100").bind(account).all<{ resource: string; amount: number; state: string; at: number; ms: number | null; resultSha256: string | null }>();
  return {
    account,
    balanceUsd: usd(await balanceOf(env, account)),
    topups: topups.results.map(({ amount, ...r }) => ({ ...r, usd: usd(amount) })),
    calls: calls.results.map(({ amount, ...r }) => ({ ...r, usd: usd(amount) })),
  };
}
