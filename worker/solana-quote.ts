// What a Solana quote needs: the facilitator's fee payer, and proof that the treasury can receive USDC.
// Looking both up takes a second or more on a new isolate, longer than a quote may wait, so a cron
// keeps the answer in D1 (settings.solana_quote) and every isolate reads it from there.
import { PAY_NETWORKS } from "../shared/catalog";
import { ataOf } from "../shared/solana";
import { cdpFetch } from "./cdp";
import { solanaCall } from "./solana";

export const SOLANA_CRON = "* * * * *";

const KEY = "solana_quote";
/** CDP rotates a pool of fee payers, and one that left the pool fails verify with "fee_payer_mismatch".
 *  So an isolate trusts its copy for a minute, and the shared one for three (the cron may run late). */
const LOCAL_MS = 60_000;
export const SHARED_MS = 180_000;
const READY_MS = 3600_000;
const RETRY_MS = 30_000;

/** `readyAt`: when the treasury's USDC account was last seen on-chain; 0 = the chain says there is none. */
type State = { owner: string; readyAt: number; feePayer: string | null; at: number };

let local: State | null = null;
let failedAt = 0;

const fresh = (s: State | null, owner: string, ms: number): s is State => !!s && s.owner === owner && Date.now() - s.at < ms;
const offer = (s: State) => (s.readyAt ? s.feePayer : null);

async function readShared(env: Env): Promise<State | null> {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(KEY).first<{ value: string }>();
    return row ? (JSON.parse(row.value) as State) : null;
  } catch {
    return null;
  }
}

async function writeShared(env: Env, s: State) {
  try {
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
    ).bind(KEY, JSON.stringify(s)).run();
  } catch (err) {
    console.error(JSON.stringify({ event: "solana_quote_store", err: String(err) }));
  }
}

// A USDC transfer to a wallet that has never held USDC fails on-chain (no token account), so Solana is
// offered only once the treasury's account exists. Null = no RPC answered, which says nothing about it.
async function treasuryReadyAt(env: Env, owner: string, prev: State | null): Promise<number | null> {
  const seen = prev?.owner === owner ? prev.readyAt : 0;
  if (seen && Date.now() - seen < READY_MS) return seen;
  const r = await solanaCall(env, "getAccountInfo", [ataOf(owner), { commitment: "confirmed", encoding: "base64" }]);
  if (r.error) return seen || null;
  return r.result?.value ? Date.now() : 0;
}

/** Undefined = the facilitator did not answer; null = it answered and takes no Solana payments. */
async function askFeePayer(env: Env): Promise<string | null | undefined> {
  try {
    const res = await cdpFetch(env, "supported");
    if (!res.ok) return undefined;
    const j = (await res.json()) as any;
    const k = j?.kinds?.find((k: any) => k.network === PAY_NETWORKS.solana.caip && k.scheme === "exact" && Number(k.x402Version ?? 2) === 2);
    return typeof k?.extra?.feePayer === "string" ? k.extra.feePayer : null;
  } catch {
    return undefined;
  }
}

/** Looks both up and stores them. A failed lookup stores nothing, so the last good answer ages out. */
export async function refreshSolanaQuote(env: Env, owner: string, prev?: State | null): Promise<string | null> {
  const last = prev === undefined ? await readShared(env) : prev;
  const [readyAt, feePayer] = await Promise.all([treasuryReadyAt(env, owner, last), askFeePayer(env)]);
  if (readyAt === null || feePayer === undefined) {
    failedAt = Date.now();
    console.error(JSON.stringify({ event: "solana_quote_lookup", rpc: readyAt !== null, facilitator: feePayer !== undefined }));
    return null;
  }
  local = { owner, readyAt, feePayer, at: Date.now() };
  failedAt = 0;
  await writeShared(env, local);
  return offer(local);
}

/** The fee payer to put in a Solana quote, or null when Solana cannot be paid right now. */
export async function solanaQuote(env: Env, owner: string): Promise<string | null> {
  if (fresh(local, owner, LOCAL_MS)) return offer(local);
  const shared = await readShared(env);
  if (fresh(shared, owner, SHARED_MS)) {
    local = shared;
    return offer(shared);
  }
  if (Date.now() - failedAt < RETRY_MS) return null;
  return refreshSolanaQuote(env, owner, shared);
}

/** The facilitator refused this fee payer: forget it here and in D1, unless a newer one is already there. */
export async function dropFeePayer(env: Env, rejected: string) {
  if (local?.feePayer === rejected) local = null;
  try {
    await env.DB.prepare("DELETE FROM settings WHERE key = ?1 AND json_extract(value, '$.feePayer') = ?2").bind(KEY, rejected).run();
  } catch {
    /* it ages out */
  }
}
