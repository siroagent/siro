// $SIRO balances and holder passes. Balances are read from Robinhood Chain and kept for 60 s in the edge cache.
// A tier counts the smaller of today's balance and the balance 24 hours ago, so a bag passed from wallet to
// wallet does not open a fresh discount or free runs in each one.
import { Hono } from "hono";
import { erc20Abi, formatUnits, getAddress, isAddress, type Address, type Hex } from "viem";
import { FREE_TOOLS, PASS_MAX_SECONDS, SIRO_DECIMALS, TIERS, passMessage, tierFor, type GrantKind, type GrantLeft, type Tier } from "../shared/holder";
import { TOKEN } from "../shared/token";
import { client } from "./onchain";

const today = () => new Date().toISOString().slice(0, 10);

export const HOLD_SECONDS = 86_400;

/** Whole $SIRO held by `addr` now, or at `block` when given; 0 when there is no token or the chain cannot be read. */
export async function siroBalance(env: Env, addr: Address, block?: bigint): Promise<number> {
  if (!TOKEN) return 0;
  const key = new Request(`https://siro.internal/siro-balance/${addr.toLowerCase()}${block === undefined ? "" : `/${block}`}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return Number(await hit.text());
  try {
    const raw = await client(env, "robinhood").readContract({ address: TOKEN.ca as Address, abi: erc20Abi, functionName: "balanceOf", args: [addr], ...(block === undefined ? {} : { blockNumber: block }) });
    const n = Number(formatUnits(raw, SIRO_DECIMALS));
    await cache.put(key, new Response(String(n), { headers: { "cache-control": block === undefined ? "max-age=60" : "max-age=600" } }));
    return n;
  } catch (e) {
    console.error(JSON.stringify({ event: "siro_balance_failed", block: block?.toString(), err: String(e).slice(0, 200) }));
    return 0;
  }
}

/** The Robinhood Chain block from about HOLD_SECONDS ago, estimated from the recent block rate; kept 10 minutes. */
export async function blockHoldAgo(env: Env): Promise<bigint | null> {
  const key = new Request("https://siro.internal/block-hold-ago");
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return BigInt(await hit.text());
  try {
    const rpc = client(env, "robinhood");
    const latest = await rpc.getBlock();
    const span = 100_000n;
    const earlier = await rpc.getBlock({ blockNumber: latest.number - span });
    const secPerBlock = Number(latest.timestamp - earlier.timestamp) / Number(span);
    if (!(secPerBlock > 0)) return null;
    const back = BigInt(Math.ceil(HOLD_SECONDS / secPerBlock));
    const n = latest.number > back ? latest.number - back : 0n;
    await cache.put(key, new Response(n.toString(), { headers: { "cache-control": "max-age=600" } }));
    return n;
  } catch (e) {
    console.error(JSON.stringify({ event: "block_hold_ago_failed", err: String(e).slice(0, 200) }));
    return null;
  }
}

/** $SIRO that counts for a tier: the smaller of the balance now and 24 hours ago. 0 when the past cannot be read. */
export async function heldSiro(env: Env, addr: Address): Promise<{ now: number; held: number }> {
  const [now, past] = await Promise.all([siroBalance(env, addr), blockHoldAgo(env)]);
  if (past === null) return { now, held: 0 };
  const then = await siroBalance(env, addr, past);
  return { now, held: Math.min(now, then) };
}

/** The tier the `x-siro-holder` header claims, checked on-chain. Null when absent, malformed or below 1M. */
export async function holderTier(env: Env, header: string | undefined): Promise<{ address: Address; siro: number; tier: Tier } | null> {
  const v = header?.trim();
  if (!v || !isAddress(v, { strict: false })) return null;
  const address = getAddress(v);
  const { held: siro } = await heldSiro(env, address);
  const tier = tierFor(siro);
  return tier ? { address, siro, tier } : null;
}

export type Pass = { address: Address; siro: number; tier: Tier };

/** Checks the signature of `x-siro-pass: <address>.<expires>.<signature>` and returns the signer. Throws a readable reason. */
export async function passSigner(env: Env, header: string): Promise<Address> {
  const [a, e, sig] = header.trim().split(".");
  if (!a || !isAddress(a, { strict: false }) || !/^\d+$/.test(e ?? "") || !/^0x[0-9a-fA-F]+$/.test(sig ?? "")) throw new Error("The holder pass is malformed. Sign a new one.");
  const expires = Number(e);
  const now = Math.floor(Date.now() / 1000);
  if (expires < now) throw new Error("The holder pass expired. Sign a new one.");
  if (expires > now + PASS_MAX_SECONDS + 60) throw new Error("A holder pass can last 24 hours at most.");
  const address = getAddress(a);
  const ok = await client(env, "robinhood")
    .verifyMessage({ address, message: passMessage(address, expires), signature: sig as Hex })
    .catch(() => false);
  if (!ok) throw new Error("The holder pass signature does not match the address.");
  return address;
}

/** Reads a holder pass: a valid signature from a wallet in a holder tier. Throws a readable reason when it does not hold. */
export async function readPass(env: Env, header: string, signer?: Address): Promise<Pass> {
  const address = signer ?? (await passSigner(env, header));
  const { now: balance, held: siro } = await heldSiro(env, address);
  const tier = tierFor(siro);
  if (!tier) {
    const min = TIERS[TIERS.length - 1].min.toLocaleString("en-US");
    throw new Error(
      tierFor(balance)
        ? `Free calls need at least ${min} $SIRO held in this wallet for 24 hours; it holds ${Math.floor(balance).toLocaleString("en-US")} now, ${Math.floor(siro).toLocaleString("en-US")} of it for 24 hours.`
        : `Free calls need at least ${min} $SIRO in this wallet; it holds ${Math.floor(balance).toLocaleString("en-US")}.`,
    );
  }
  return { address, siro, tier };
}

export async function freeUsed(env: Env, address: string) {
  const row = await env.DB.prepare("SELECT n FROM holder_free WHERE address = ?1 AND day = ?2").bind(address.toLowerCase(), today()).first<{ n: number }>();
  return row?.n ?? 0;
}

/** Takes one free call if the day's allowance has room. Returns the calls left after it, or null when used up. */
export async function takeFree(env: Env, address: string, perDay: number): Promise<number | null> {
  const row = await env.DB.prepare(
    "INSERT INTO holder_free (address, day, n) VALUES (?1, ?2, 1) ON CONFLICT (address, day) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n",
  )
    .bind(address.toLowerCase(), today(), perDay)
    .first<{ n: number }>();
  return row ? perDay - row.n : null;
}
export async function giveBackFree(env: Env, address: string) {
  await env.DB.prepare("UPDATE holder_free SET n = n - 1 WHERE address = ?1 AND day = ?2 AND n > 0").bind(address.toLowerCase(), today()).run();
}

/** Free runs left in the wallet's grant, per kind; all zero when it has none. */
export async function grantLeft(env: Env, address: string): Promise<GrantLeft> {
  const { results } = await env.DB.prepare("SELECT kind, total - used AS left FROM grants WHERE address = ?1").bind(address.toLowerCase()).all<{ kind: GrantKind; left: number }>();
  const out: GrantLeft = { call: 0, image: 0, video: 0 };
  for (const r of results ?? []) if (r.kind in out) out[r.kind] = Math.max(0, r.left);
  return out;
}
/** Takes one granted run of `kind`. Returns the runs left after it, or null when the wallet has none left. */
export async function takeGrant(env: Env, address: string, kind: GrantKind): Promise<number | null> {
  const row = await env.DB.prepare("UPDATE grants SET used = used + 1 WHERE address = ?1 AND kind = ?2 AND used < total RETURNING total - used AS left")
    .bind(address.toLowerCase(), kind)
    .first<{ left: number }>();
  return row ? row.left : null;
}
export async function giveBackGrant(env: Env, address: string, kind: GrantKind) {
  await env.DB.prepare("UPDATE grants SET used = used - 1 WHERE address = ?1 AND kind = ?2 AND used > 0").bind(address.toLowerCase(), kind).run();
}

/** GET /api/holder/:address — balance, tier and today's free calls. Free. */
export const holder = new Hono<{ Bindings: Env }>();
holder.get("/holder/:address", async (c) => {
  const a = c.req.param("address");
  if (!isAddress(a, { strict: false })) return c.json({ error: "invalid_address", message: "Use a 0x address." }, 400);
  const address = getAddress(a);
  const { now: siro, held } = await heldSiro(c.env, address);
  const tier = tierFor(held);
  const [used, grant] = await Promise.all([tier ? freeUsed(c.env, address) : 0, grantLeft(c.env, address)]);
  c.header("Cache-Control", "private, max-age=10");
  c.header("Access-Control-Allow-Origin", "*");
  return c.json({
    address,
    token: TOKEN?.ca ?? null,
    siro,
    held24h: held,
    tier: tier ? { name: tier.name, discountPct: tier.discountPct, freePerDay: tier.freePerDay } : null,
    freeLeftToday: tier ? Math.max(0, tier.freePerDay - used) : 0,
    freeTools: FREE_TOOLS,
    grant,
    tiers: TIERS,
  });
});
