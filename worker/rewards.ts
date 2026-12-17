// New-wallet reward claims (shared/rewards.ts). A claim is checked against the signer on Robinhood Chain first,
// then Base, so a smart wallet that only exists on Base can still sign with its own contract (ERC-1271).
import { getAddress, isAddress, type Hex } from "viem";
import { CLAIMS_CLOSE, REWARD_SIRO, REWARD_WALLETS, claimMessage, isRewardWallet, type Rewards } from "../shared/rewards";
import { Fail } from "./fail";
import { client } from "./onchain";

const closes = Date.parse(CLAIMS_CLOSE);

export async function rewardList(env: Env, now = Date.now()): Promise<Rewards> {
  const { results } = await env.DB.prepare("SELECT address, claimed_at, tx FROM reward_claims").all<{ address: string; claimed_at: number; tx: string | null }>();
  const rows = new Map(results.map((r) => [r.address, r]));
  return {
    amount: REWARD_SIRO,
    closesAt: CLAIMS_CLOSE,
    open: now < closes,
    wallets: REWARD_WALLETS.map((a) => {
      const r = rows.get(a);
      return { address: a, claimedAt: r ? new Date(r.claimed_at * 1000).toISOString() : null, tx: r?.tx ?? null };
    }),
    burnTx: rows.get("burn")?.tx ?? null,
  };
}

async function signedBy(env: Env, address: Hex, signature: Hex, message: string) {
  for (const net of ["robinhood", "base"] as const) {
    if (await client(env, net).verifyMessage({ address, message, signature }).catch(() => false)) return true;
  }
  return false;
}

export async function claimReward(env: Env, body: unknown, now = Date.now()) {
  const b = (body ?? {}) as { address?: unknown; signature?: unknown };
  const a = typeof b.address === "string" ? b.address.trim() : "";
  const sig = typeof b.signature === "string" ? b.signature.trim() : "";
  if (!isAddress(a, { strict: false })) throw new Fail(400, "invalid_address", "address must be a 0x wallet address.");
  if (!/^0x[0-9a-fA-F]{130,4000}$/.test(sig)) throw new Fail(400, "invalid_signature", "signature must be the 0x hex signature of the claim message.");
  if (now >= closes) throw new Fail(409, "claims_closed", `Claims closed at ${CLAIMS_CLOSE}. Unclaimed rewards are burned.`);
  if (!isRewardWallet(a)) throw new Fail(404, "not_a_reward_wallet", "This wallet is not one of the 15 reward wallets.");
  const address = a.toLowerCase();
  if (!(await signedBy(env, getAddress(a), sig as Hex, claimMessage(address)))) {
    throw new Fail(403, "signature_mismatch", "The signature does not match this wallet and the claim message.");
  }
  await env.DB.prepare("INSERT INTO reward_claims (address, claimed_at, signature) VALUES (?1, ?2, ?3) ON CONFLICT(address) DO NOTHING")
    .bind(address, Math.floor(now / 1000), sig)
    .run();
  const row = await env.DB.prepare("SELECT claimed_at, tx FROM reward_claims WHERE address = ?1").bind(address).first<{ claimed_at: number; tx: string | null }>();
  return { address, claimedAt: new Date((row?.claimed_at ?? 0) * 1000).toISOString(), tx: row?.tx ?? null, amount: REWARD_SIRO };
}
