import { describe, expect, it } from "vitest";
import { parseUnits, type Address } from "viem";
import { MAX_SLIPPAGE_BPS, NATIVE, ROUTERS, SwapError, TOKENS, checkBuild, executeSwap, quoteSwap, type SwapQuote } from "../shared/swap";

const ROUTER = ROUTERS.robinhood[0];
const EVIL: Address = "0x1111111111111111111111111111111111111111";
const FROM: Address = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const [ETH, , USDG] = TOKENS.robinhood;

const route = (router: string, amountInUsd = "3", amountOut = "3000000") =>
  (async () => new Response(JSON.stringify({ data: { routerAddress: router, routeSummary: { amountOut, amountInUsd, amountOutUsd: "2.99", gasUsd: "0.01" } } }))) as unknown as typeof fetch;

const quote = (over: Partial<SwapQuote> = {}): SwapQuote => ({
  network: "robinhood", tokenIn: ETH, tokenOut: USDG, amountIn: "0.001", amountOut: "3", amountInUsd: 3, amountOutUsd: 2.99,
  gasUsd: 0.01, impactPct: 0.3, routerAddress: ROUTER, route: {}, at: Date.now(), ...over,
});
const amountIn = parseUnits("0.001", 18);
const data = `0xe21fd0e9${"00".repeat(12)}${FROM.slice(2).toLowerCase()}${"00".repeat(32)}`;
const build = (over: Record<string, unknown> = {}) => ({ routerAddress: ROUTER, data, transactionValue: amountIn.toString(), amountIn: amountIn.toString(), amountOut: "2990000", ...over });
const check = (b: Record<string, unknown>, native = true) => checkBuild({ quote: quote(), build: b, from: FROM, amountIn, native, slippageBps: 100 });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof SwapError ? e.code : "other";
  }
  return "ok";
};

describe("swap router allowlist", () => {
  it("lists one KyberSwap router per network, as a checksummed address", () => {
    for (const net of ["robinhood", "base"] as const) expect(ROUTERS[net]).toEqual(["0x6131B5fae19EA4f9D964eAc0408E4408b66337b5"]);
  });

  it("accepts a quote that names the KyberSwap router", async () => {
    const q = await quoteSwap({ network: "robinhood", tokenIn: ETH, tokenOut: USDG, amount: "0.001", fetch: route(ROUTER.toLowerCase()) });
    expect(q.routerAddress).toBe(ROUTER);
  });

  it("refuses a quote that names any other router", async () => {
    await expect(quoteSwap({ network: "robinhood", tokenIn: ETH, tokenOut: USDG, amount: "0.001", fetch: route(EVIL) })).rejects.toMatchObject({ code: "unknown_router" });
  });

  it("values the swap at the stable side when Kyber prices it lower", async () => {
    const q = await quoteSwap({ network: "robinhood", tokenIn: USDG, tokenOut: ETH, amount: "50", fetch: route(ROUTER, "0.5", "1000000000000000") });
    expect(q.amountInUsd).toBe(50);
  });
});

describe("checkBuild", () => {
  it("passes a clean native swap", () => {
    expect(code(() => check(build()))).toBe("ok");
  });

  it("refuses a router outside the allowlist", () => {
    expect(code(() => check(build({ routerAddress: EVIL })))).toBe("unknown_router");
  });

  it("refuses ETH the swap does not need", () => {
    expect(code(() => check(build({ transactionValue: (amountIn * 2n).toString() })))).toBe("bad_value");
    expect(code(() => check(build({ transactionValue: "1" }), false))).toBe("bad_value");
  });

  it("refuses a different input amount", () => {
    expect(code(() => check(build({ amountIn: "1" })))).toBe("bad_amount");
  });

  it("refuses call data that does not pay the sender", () => {
    expect(code(() => check(build({ data: `0xe21fd0e9${"00".repeat(64)}` })))).toBe("bad_recipient");
    expect(code(() => check(build({ data: "0x" })))).toBe("bad_build");
  });

  it("refuses an output far below the quote", () => {
    expect(code(() => check(build({ amountOut: "2000000" })))).toBe("worse_than_quote");
  });

  it("caps slippage at 5%", () => {
    expect(MAX_SLIPPAGE_BPS).toBe(500);
  });

  it("treats ETH as native by its placeholder address", () => {
    expect(ETH.address).toBe(NATIVE);
  });
});

describe("swap gas limit", () => {
  const send = async (estimateGas: () => Promise<bigint>) => {
    const sent: { to: string; gas?: bigint; value?: bigint }[] = [];
    const client = { getBalance: async () => parseUnits("1", 18), estimateGas, waitForTransactionReceipt: async () => ({ status: "success" }) };
    const wallet = { account: { address: FROM }, chain: undefined, sendTransaction: async (t: (typeof sent)[number]) => (sent.push(t), "0xabc") };
    const fetchBuild = (async () => new Response(JSON.stringify({ data: build() }))) as unknown as typeof fetch;
    await executeSwap({ quote: quote(), wallet: wallet as any, client: client as any, fetch: fetchBuild });
    return sent;
  };

  it("leaves 25% over the estimate", async () => {
    expect(await send(async () => 200_000n)).toMatchObject([{ to: ROUTER, gas: 250_000n, value: amountIn }]);
  });

  it("lets the wallet estimate when the RPC gives no estimate", async () => {
    const [tx] = await send(async () => Promise.reject(new Error("rpc down")));
    expect(tx.gas).toBeUndefined();
  });
});
