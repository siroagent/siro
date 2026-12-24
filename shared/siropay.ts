// Paying for a tool by burning $SIRO. $SIRO is a plain ERC-20 (no permit, no EIP-3009), so it cannot ride the
// x402 "exact" flow the stablecoins use. Instead the payer's own wallet sends the quoted $SIRO to the dead address,
// then sends the transaction hash with a signature over it. Siro checks the burn on-chain and runs the tool.
// Nobody at Siro ever holds the tokens, and every burn is public on the explorer.
//
// Shared by the worker (quotes and checks), the browser and the CLI (their own price read and caps).
import { encodeAbiParameters, keccak256, parseAbi, type Address, type Hex, type PublicClient } from "viem";

export const SCHEME = "siro-burn";
export const SIRO_TOKEN: Address = "0x4471866fee3309c542386ff2a2ffa755e8298497";
export const BURN_ADDRESS: Address = "0x000000000000000000000000000000000000dEaD";
export const NETWORK = "eip155:4663";

/** Uniswap v4 PoolManager on Robinhood Chain and the SIRO/ETH pool in it (native ETH is currency0, SIRO currency1). */
export const POOL_MANAGER: Address = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
export const SIRO_POOL_ID: Hex = "0x009c2e88399284bfb2e886a1ed0d916bb097e54ad3b122a3e438957bd3bc306b";
/** Uniswap v3 WETH/USDG 0.01% pool on Robinhood Chain, the deepest dollar pool for ETH. WETH is token0, USDG token1. */
export const ETH_USD_POOL: Address = "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca";

/** Only cheap tools in phase 1: Siro pays the upstream cost in dollars while the payer burns $SIRO. */
export const MAX_TOOL_USD = 0.01;
/** How long a quote waits for its burn. */
export const QUOTE_SECONDS = 120;
/** A burn whose call failed stays good for a retry of the same tool this long. */
/** A burn mined this long after its quote ended still pays: a wallet prompt can sit open, and the tokens are gone either way. */
export const LATE_SECONDS = 900;
export const RETRY_SECONDS = 86_400;
/** Price samples are kept per minute; the quote uses the lower of now and the average over this window. */
export const WINDOW_SECONDS = 1800;
/** Fewer samples than this in the window and no $SIRO quote is given (cold start, or the sampler stopped). */
export const MIN_SAMPLES = 10;
/** If the price now is this far from the window average, the option is switched off until it calms down. */
export const MAX_DRIFT = 0.15;
/** Below this much in the pool (both sides, in USD) the price is too easy to push, so no $SIRO quotes. */
export const MIN_DEPTH_USD = 3000;
/** The CLI and the browser refuse a quote asking for more than this times their own price read. */
export const CLIENT_SLACK = 1.1;
/** The last 9 digits of a quoted amount (in wei, far below one token) carry the quote's number. */
export const TAG = 1_000_000_000n;

const Q96 = 2n ** 96n;

export type SiroPrice = { siroUsd: number; ethUsd: number; depthUsd: number };

/** The storage slot of a v4 pool's state in the PoolManager (StateLibrary: pools mapping at slot 6). */
export const poolSlot = (poolId: Hex) => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [poolId, 6n]));

const extsload = parseAbi(["function extsload(bytes32 slot) view returns (bytes32)"]);
const slot0 = parseAbi(["function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)"]);

/** sqrtPriceX96 squared as token1 per token0, both 18 decimals here. */
export const ratio = (sqrtPriceX96: bigint) => {
  const s = Number(sqrtPriceX96) / Number(Q96);
  return s * s;
};

/**
 * The $SIRO price in USD read from the chain: SIRO per ETH from the v4 pool, ETH in USDG from the v3 pool.
 * depthUsd is the pool's in-range value (virtual reserves at the current price), both sides together.
 */
export async function readSiroPrice(client: Pick<PublicClient, "readContract">): Promise<SiroPrice> {
  const slot = poolSlot(SIRO_POOL_ID);
  const liqSlot = `0x${(BigInt(slot) + 3n).toString(16).padStart(64, "0")}` as Hex;
  const [s0, liq, eth] = await Promise.all([
    client.readContract({ address: POOL_MANAGER, abi: extsload, functionName: "extsload", args: [slot] }),
    client.readContract({ address: POOL_MANAGER, abi: extsload, functionName: "extsload", args: [liqSlot] }),
    client.readContract({ address: ETH_USD_POOL, abi: slot0, functionName: "slot0" }),
  ]);
  const sqrtP = BigInt(s0 as Hex) & ((1n << 160n) - 1n);
  if (sqrtP === 0n) throw new Error("The SIRO pool has no price.");
  const siroPerEth = ratio(sqrtP);
  // token1 (USDG, 6 decimals) per token0 (WETH, 18 decimals).
  const ethUsd = ratio(eth[0]) * 1e12;
  const L = Number(BigInt(liq as Hex) & ((1n << 128n) - 1n));
  const ethSide = (L / (Number(sqrtP) / Number(Q96))) / 1e18;
  const depthUsd = ethSide * ethUsd * 2;
  const siroUsd = ethUsd / siroPerEth;
  if (!(siroUsd > 0) || !(ethUsd > 100) || !Number.isFinite(siroUsd)) throw new Error("The SIRO price read makes no sense.");
  return { siroUsd, ethUsd, depthUsd };
}

export type Guard = { ok: true; priceUsd: number } | { ok: false; reason: "no_samples" | "drift" | "thin_pool" };

/** The price a quote may use: the lower of now and the window average (more tokens, never fewer), or why none. */
export function guardPrice(now: SiroPrice, window: number[]): Guard {
  if (now.depthUsd < MIN_DEPTH_USD) return { ok: false, reason: "thin_pool" };
  if (window.length < MIN_SAMPLES) return { ok: false, reason: "no_samples" };
  const avg = window.reduce((a, b) => a + b, 0) / window.length;
  if (Math.abs(now.siroUsd - avg) / avg > MAX_DRIFT) return { ok: false, reason: "drift" };
  return { ok: true, priceUsd: Math.min(now.siroUsd, avg) };
}

/** $SIRO wei for a price in 6-decimal USD units, rounded up to whole tags, with the quote's number in the last digits. */
export function quoteAmount(usdUnits: bigint, priceUsd: number, tag: bigint): bigint {
  if (tag < 0n || tag >= TAG) throw new Error("tag out of range");
  // wei = usd / price * 1e18, done in integers: usdUnits * 1e12 * 1e18 / (price * 1e18).
  const priceE18 = BigInt(Math.round(priceUsd * 1e18));
  if (priceE18 <= 0n) throw new Error("price out of range");
  const wei = (usdUnits * 10n ** 30n + priceE18 - 1n) / priceE18;
  return ((wei + TAG - 1n) / TAG) * TAG + tag;
}

export const tagOf = (wei: bigint) => wei % TAG;

/** What the payer signs after the burn, so nobody else can claim it. */
export const burnMessage = (quoteId: string, tx: string) => `Siro: pay with this $SIRO burn\nquote: ${quoteId}\ntx: ${tx.toLowerCase()}`;

/** The x-siro-burn header: base64 JSON { quote, tx, signature }. */
export type BurnProof = { quote: string; tx: Hex; signature: Hex };
export const encodeProof = (p: BurnProof) => btoa(JSON.stringify(p));
export function decodeProof(raw: string): BurnProof | null {
  try {
    const p = JSON.parse(atob(raw.trim()));
    if (typeof p?.quote !== "string" || !/^[a-z0-9]{8,40}$/.test(p.quote)) return null;
    if (typeof p.tx !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(p.tx)) return null;
    if (typeof p.signature !== "string" || !/^0x[0-9a-fA-F]{130,}$/.test(p.signature)) return null;
    return { quote: p.quote, tx: p.tx.toLowerCase() as Hex, signature: p.signature as Hex };
  } catch {
    return null;
  }
}

/** The quote Siro puts in a 402 answer under `siro.burn` when asked with x-siro-pay: siro. */
export type BurnQuote = {
  scheme: typeof SCHEME;
  network: typeof NETWORK;
  quote: string;
  token: Address;
  to: Address;
  amount: string;
  usd: number;
  priceUsd: number;
  expires: number;
  retryUntilSeconds: number;
  message: string;
};

/**
 * A client's own check of a $SIRO quote before it burns anything: the right token, the dead address, the
 * network, and an amount no more than CLIENT_SLACK times what the client's own price read says the tool costs.
 */
export function checkQuote(q: BurnQuote, toolUsd: number, ownPriceUsd: number): string | null {
  if (q.scheme !== SCHEME || q.network !== NETWORK) return "not a $SIRO burn quote on Robinhood Chain";
  if (q.token.toLowerCase() !== SIRO_TOKEN.toLowerCase()) return "the quote names another token";
  if (q.to.toLowerCase() !== BURN_ADDRESS.toLowerCase()) return "the quote does not burn to the dead address";
  if (Math.abs(q.usd - toolUsd) > 1e-9) return `the quote is for $${q.usd}, not the tool's $${toolUsd}`;
  const fair = (toolUsd / ownPriceUsd) * 1e18;
  if (Number(BigInt(q.amount)) > fair * CLIENT_SLACK) return "the quote asks for more $SIRO than the price read here allows";
  return null;
}

/** Monday 00:00 UTC of the week holding `t` (unix seconds): the weekly budget resets then. */
export function weekStart(t: number): number {
  const day = Math.floor(t / 86400);
  // 1 Jan 1970 was a Thursday; Monday is 3 days later.
  const sinceMonday = (day - 4 + 7 * 1000) % 7;
  return (day - sinceMonday) * 86400;
}
