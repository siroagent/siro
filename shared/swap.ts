// Token swaps on Robinhood Chain and Base through the KyberSwap aggregator (public API, no
// key). Quotes and transactions are built where the wallet lives (browser or CLI): Kyber
// refuses calls from Cloudflare's servers, and the key never leaves the user's device anyway.
import { erc20Abi, formatUnits, getAddress, isAddress, parseUnits, type Address, type Hex, type PublicClient, type WalletClient } from "viem";

export type Net = "robinhood" | "base";
export type Token = { symbol: string; name: string; address: Address; decimals: number | null; kind?: "native" | "stable" | "wrapped" | "stock" };

export const NATIVE: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

export const TOKENS: Record<Net, Token[]> = {
  robinhood: [
    { symbol: "ETH", name: "Ether", address: NATIVE, decimals: 18, kind: "native" },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", decimals: 18, kind: "wrapped" },
    { symbol: "USDG", name: "Global Dollar", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", decimals: 6, kind: "stable" },
  ],
  base: [
    { symbol: "ETH", name: "Ether", address: NATIVE, decimals: 18, kind: "native" },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x4200000000000000000000000000000000000006", decimals: 18, kind: "wrapped" },
    { symbol: "USDC", name: "USD Coin", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, kind: "stable" },
  ],
};

const KYBER = (net: Net) => `https://aggregator-api.kyberswap.com/${net}/api/v1`;

/** The only contracts a swap may approve or send to: KyberSwap MetaAggregationRouterV2, same address on both chains.
 *  A route that names any other router is refused, so a bad or hijacked API answer cannot redirect funds. */
export const ROUTERS: Record<Net, Address[]> = {
  robinhood: ["0x6131B5fae19EA4f9D964eAc0408E4408b66337b5"],
  base: ["0x6131B5fae19EA4f9D964eAc0408E4408b66337b5"],
};
const allowed = (net: Net, a: unknown): Address => {
  if (typeof a !== "string" || !isAddress(a) || !ROUTERS[net].some((r) => r.toLowerCase() === a.toLowerCase()))
    throw new SwapError("unknown_router", `The route asks to use ${typeof a === "string" ? a : "no"} router, which is not the KyberSwap router Siro allows on ${net}. Nothing was sent.`);
  return getAddress(a);
};
/** Highest slippage a caller may ask for (5%). */
export const MAX_SLIPPAGE_BPS = 500;
/** Gas limit of a swap, as a percentage of the estimate. */
export const GAS_LIMIT_PCT = 125n;
const HEADERS = { "x-client-id": "siro", accept: "application/json" };

export class SwapError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Resolve "ETH", "USDC", "TSLA" or a 0x address to a token with decimals.
 * `lookup` finds symbols outside the built-in list (e.g. Robinhood stock tokens).
 */
export async function resolveToken(net: Net, ref: string, client: PublicClient, lookup?: (net: Net, symbol: string) => Promise<Token | null>): Promise<Token> {
  const r = ref.trim();
  let t: Token | null = null;
  if (isAddress(r)) t = TOKENS[net].find((x) => x.address.toLowerCase() === r.toLowerCase()) ?? { symbol: "?", name: "", address: getAddress(r), decimals: null };
  else {
    t = TOKENS[net].find((x) => x.symbol.toLowerCase() === r.toLowerCase()) ?? null;
    if (!t && lookup) {
      // Symbols outside the built-in list come from a server; the chain has the last word on what the address is.
      const found = await lookup(net, r);
      if (found) {
        if (!isAddress(found.address)) throw new SwapError("bad_lookup", `The token list gave no valid address for "${r}".`);
        t = { ...found, address: getAddress(found.address), decimals: null, symbol: "?", name: found.name };
        const onchain = await resolveToken(net, t.address, client);
        if (onchain.symbol.toLowerCase() !== r.toLowerCase())
          throw new SwapError("symbol_mismatch", `The token list says ${r} is ${t.address}, but that contract calls itself ${onchain.symbol}. Nothing was quoted.`);
        return { ...onchain, name: found.name, kind: found.kind };
      }
    }
  }
  if (!t) throw new SwapError("unknown_token", `Unknown token "${r}" on ${net}. Use a symbol (ETH, ${net === "base" ? "USDC" : "USDG, TSLA"}) or a 0x address.`);
  if (t.decimals === null || t.symbol === "?") {
    const [dec, sym] = await client.multicall({ contracts: [{ address: t.address, abi: erc20Abi, functionName: "decimals" }, { address: t.address, abi: erc20Abi, functionName: "symbol" }], allowFailure: true });
    if (dec.status !== "success") throw new SwapError("not_a_token", `${t.address} is not an ERC-20 token on ${net}.`);
    t = { ...t, decimals: Number(dec.result), symbol: t.symbol === "?" && sym.status === "success" ? String(sym.result) : t.symbol };
  }
  return t;
}

export type SwapQuote = {
  network: Net;
  tokenIn: Token;
  tokenOut: Token;
  amountIn: string;
  amountOut: string;
  amountInUsd: number | null;
  amountOutUsd: number | null;
  gasUsd: number | null;
  /** Percent lost between USD in and USD out (route fees + impact), when both are known. */
  impactPct: number | null;
  routerAddress: Address;
  route: unknown;
  at: number;
};

/** Ask Kyber for the best route. `amount` is human units of tokenIn ("0.5"). */
export async function quoteSwap(o: { network: Net; tokenIn: Token; tokenOut: Token; amount: string; fetch?: typeof fetch }): Promise<SwapQuote> {
  const f = o.fetch ?? fetch;
  if (o.tokenIn.address.toLowerCase() === o.tokenOut.address.toLowerCase()) throw new SwapError("same_token", "Pick two different tokens.");
  let units: bigint;
  try {
    units = parseUnits(o.amount, o.tokenIn.decimals ?? 18);
  } catch {
    throw new SwapError("invalid_amount", `"${o.amount}" is not an amount.`);
  }
  if (units <= 0n) throw new SwapError("invalid_amount", "Amount must be above zero.");
  const q = new URLSearchParams({ tokenIn: o.tokenIn.address, tokenOut: o.tokenOut.address, amountIn: units.toString(), gasInclude: "true" });
  const res = await f(`${KYBER(o.network)}/routes?${q}`, { headers: HEADERS }).catch(() => null);
  const j: any = await res?.json().catch(() => null);
  const s = j?.data?.routeSummary;
  if (!res?.ok || !s) throw new SwapError("no_route", j?.message && j.message !== "successfully" ? `No route: ${j.message}` : "No swap route found for that pair and size.");
  const amountOut = formatUnits(BigInt(s.amountOut), o.tokenOut.decimals ?? 18);
  // Kyber prices the swap; when one side is a dollar stable, that side is a price we know ourselves. The cap
  // check uses the higher of the two, so an under-priced quote cannot slip a large swap under the cap.
  const stable = (t: Token, amt: string) => (t.kind === "stable" ? Number(amt) : 0);
  const inUsd = Math.max(Number(s.amountInUsd) || 0, stable(o.tokenIn, o.amount), stable(o.tokenOut, amountOut));
  const outUsd = Number(s.amountOutUsd);
  return {
    network: o.network,
    tokenIn: o.tokenIn,
    tokenOut: o.tokenOut,
    amountIn: o.amount,
    amountOut,
    amountInUsd: Number.isFinite(inUsd) && inUsd > 0 ? inUsd : null,
    amountOutUsd: Number.isFinite(outUsd) && outUsd > 0 ? outUsd : null,
    gasUsd: Number(s.gasUsd) || null,
    impactPct: inUsd > 0 && outUsd > 0 ? Math.round((1 - outUsd / inUsd) * 10000) / 100 : null,
    routerAddress: allowed(o.network, j.data.routerAddress),
    route: s,
    at: Date.now(),
  };
}

/**
 * Approve (exact amount, only if needed) and send the swap from the wallet's account.
 * Every step is reported through `step` so a UI can show progress.
 */
export async function executeSwap(o: { quote: SwapQuote; wallet: WalletClient; client: PublicClient; slippageBps?: number; fetch?: typeof fetch; step?: (s: string, tx?: Hex) => void }) {
  const f = o.fetch ?? fetch;
  const { quote } = o;
  const account = o.wallet.account;
  if (!account) throw new SwapError("no_account", "No wallet account to swap from.");
  if (Date.now() - quote.at > 90_000) throw new SwapError("stale_quote", "The quote is older than 90 seconds. Get a fresh one.");
  const from = account.address;
  const amountIn = parseUnits(quote.amountIn, quote.tokenIn.decimals ?? 18);
  const native = quote.tokenIn.address.toLowerCase() === NATIVE.toLowerCase();
  allowed(quote.network, quote.routerAddress);
  const slippageBps = o.slippageBps ?? 100;
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAX_SLIPPAGE_BPS)
    throw new SwapError("bad_slippage", `Slippage must be 1 to ${MAX_SLIPPAGE_BPS} basis points (0.01% to 5%).`);

  const eth = await o.client.getBalance({ address: from });
  if (eth === 0n) throw new SwapError("no_gas", `The wallet has no ETH on ${quote.network} to pay gas. Send a little ETH first.`);
  if (native ? eth < amountIn : (await o.client.readContract({ address: quote.tokenIn.address, abi: erc20Abi, functionName: "balanceOf", args: [from] })) < amountIn)
    throw new SwapError("insufficient_balance", `Not enough ${quote.tokenIn.symbol} in ${from.slice(0, 6)}…${from.slice(-4)}.`);

  let approveTx: Hex | undefined;
  if (!native) {
    const allowance = await o.client.readContract({ address: quote.tokenIn.address, abi: erc20Abi, functionName: "allowance", args: [from, quote.routerAddress] });
    if (allowance < amountIn) {
      o.step?.("approving");
      approveTx = await o.wallet.writeContract({ address: quote.tokenIn.address, abi: erc20Abi, functionName: "approve", args: [quote.routerAddress, amountIn], account, chain: o.wallet.chain });
      const r = await o.client.waitForTransactionReceipt({ hash: approveTx });
      if (r.status !== "success") throw new SwapError("approve_failed", "The approval transaction failed.");
    }
  }

  o.step?.("building");
  const res = await f(`${KYBER(quote.network)}/route/build`, {
    method: "POST",
    headers: { ...HEADERS, "content-type": "application/json" },
    body: JSON.stringify({ routeSummary: quote.route, sender: from, recipient: from, slippageTolerance: slippageBps, deadline: Math.floor(Date.now() / 1000) + 1200, source: "siro" }),
  }).catch(() => null);
  const j: any = await res?.json().catch(() => null);
  if (!res?.ok || !j?.data?.data) throw new SwapError("build_failed", j?.message ? `Route build failed: ${j.message}` : "Could not build the swap. Get a fresh quote.");
  const built = checkBuild({ quote, build: j.data, from, amountIn, native, slippageBps });

  // Pools can move between the estimate and the block, and a route may then need a little more gas than estimated.
  // Unused gas is not charged. Without an estimate here, the wallet makes its own.
  const estimate = await o.client.estimateGas({ account: from, to: built.to, data: built.data, value: built.value }).catch(() => null);
  const gas = estimate ? (estimate * GAS_LIMIT_PCT) / 100n : undefined;

  o.step?.("swapping");
  const tx = await o.wallet.sendTransaction({ to: built.to, data: built.data, value: built.value, gas, account, chain: o.wallet.chain });
  const receipt = await o.client.waitForTransactionReceipt({ hash: tx });
  if (receipt.status !== "success") throw new SwapError("swap_reverted", "The swap reverted on-chain (price moved past your slippage). Nothing was swapped; gas was spent.");
  return { approveTx, tx, amountOutMin: formatUnits(BigInt(j.data.amountOut ?? "0"), quote.tokenOut.decimals ?? 18) };
}

/**
 * Checks the transaction KyberSwap built before the wallet signs it. Throws SwapError on anything off:
 * a router outside the allowlist or other than the one approved, ETH sent that the swap does not need,
 * a different input amount, a recipient that is not the sender, or an expected output far below the quote.
 */
export function checkBuild(o: { quote: SwapQuote; build: any; from: Address; amountIn: bigint; native: boolean; slippageBps: number }) {
  const b = o.build ?? {};
  const to = allowed(o.quote.network, b.routerAddress);
  if (to.toLowerCase() !== o.quote.routerAddress.toLowerCase()) throw new SwapError("router_changed", "The built swap goes to a different router than the quote. Nothing was sent.");
  let value: bigint;
  try {
    value = BigInt(b.transactionValue ?? "0");
  } catch {
    throw new SwapError("bad_build", "The built swap has an unreadable ETH value. Nothing was sent.");
  }
  if (value !== (o.native ? o.amountIn : 0n)) throw new SwapError("bad_value", "The built swap sends a different amount of ETH than you are swapping. Nothing was sent.");
  if (b.amountIn !== undefined && String(b.amountIn) !== o.amountIn.toString()) throw new SwapError("bad_amount", "The built swap spends a different amount than the quote. Nothing was sent.");
  const data = typeof b.data === "string" ? b.data.toLowerCase() : "";
  if (!/^0x[0-9a-f]{8,}$/.test(data)) throw new SwapError("bad_build", "The built swap has no call data. Nothing was sent.");
  if (!data.includes(o.from.slice(2).toLowerCase())) throw new SwapError("bad_recipient", "The built swap does not pay out to your own address. Nothing was sent.");
  const quoted = parseUnits(o.quote.amountOut, o.quote.tokenOut.decimals ?? 18);
  if (b.amountOut !== undefined) {
    let out: bigint;
    try {
      out = BigInt(b.amountOut);
    } catch {
      throw new SwapError("bad_build", "The built swap has an unreadable output amount. Nothing was sent.");
    }
    // The build may re-price a little since the quote; more than the slippage plus 1% means something is off.
    if (out * 10000n < quoted * BigInt(10000 - o.slippageBps - 100)) throw new SwapError("worse_than_quote", "The built swap pays out much less than the quote. Get a fresh quote.");
  }
  return { to, data: data as Hex, value };
}
