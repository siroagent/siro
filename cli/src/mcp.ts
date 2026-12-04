// `siro mcp`: a stdio MCP server so Claude, Cursor and other MCP clients can use the local
// Siro wallet. Payments stay inside the caps in ~/.siro/config.json. Swaps are off
// unless you turn them on with `siro limits --mcp-swaps on`.
// The keystore password comes from SIRO_PASSWORD in the MCP client's config.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SiroError } from "./core.js";
import { openWallet } from "./local.js";
import { config, spendLog } from "./store.js";
import { updateNotice } from "./update.js";
import { VERSION } from "./version.js";

const NET = z.enum(["robinhood", "solana", "base", "arbitrum", "polygon"]).optional().describe("Payment network: robinhood (USDG), or solana, base, arbitrum or polygon (USDC). Defaults to your configured network.");
const SWAP_NET = z.enum(["robinhood", "base"]).optional().describe("Swap network: robinhood or base. Defaults to your configured network when it is one of these, else robinhood.");

function text(v: unknown) {
  return { content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] };
}

/** Media in results goes back as MCP image content instead of a giant base64 string. */
function result(v: any) {
  const content: any[] = [];
  const scrub = (x: any): any => {
    if (typeof x === "string" && /^data:(image|audio)\/[\w.+-]+;base64,/.test(x)) {
      const [head, data] = x.split(",");
      const mimeType = head.slice(5, head.indexOf(";"));
      if (mimeType.startsWith("image/")) content.push({ type: "image", data, mimeType });
      return `[${mimeType}, ${Math.round((data.length * 3) / 4 / 1024)} KB${mimeType.startsWith("image/") ? ", attached" : ""}]`;
    }
    if (Array.isArray(x)) return x.map(scrub);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, scrub(y)]));
    return x;
  };
  const clean = scrub(v);
  return { content: [{ type: "text" as const, text: JSON.stringify(clean, null, 2) }, ...content] };
}

function failure(e: any) {
  const msg = e instanceof SiroError ? `${e.code}: ${e.message}` : String(e?.message ?? e);
  if (e instanceof SiroError && e.detail) return { isError: true, content: [{ type: "text" as const, text: `${msg}\n${JSON.stringify(e.detail, null, 2)}` }], structuredContent: { error: { code: e.code, message: e.message }, ...e.detail } };
  return { isError: true, content: [{ type: "text" as const, text: msg }] };
}

export async function runMcp() {
  const password = process.env.SIRO_PASSWORD;
  if (!password) {
    process.stderr.write("Set SIRO_PASSWORD in your MCP client's env for this server.\n");
    process.exit(1);
  }
  const wm = openWallet(password);
  // Never printed (stdout is the protocol): an outdated CLI shows up in siro_wallet instead.
  const update = updateNotice(VERSION, process.env.SIRO_URL ?? "https://siroagent.com").catch(() => null);
  const server = new McpServer({ name: "siro", version: VERSION });

  server.registerTool(
    "siro_wallet",
    { title: "Wallet status", description: "The agent wallet's addresses, stablecoin and gas balances on Robinhood Chain, Base, Solana, Arbitrum and Polygon, spending caps and today's spend.", inputSchema: {} },
    async () => {
      try {
        return text({ address: wm.address, balances: await wm.balances(), limits: wm.limits, spentTodayUsd: Number(wm.spentToday().toFixed(6)), network: wm.network, swapsEnabled: !!config().mcpSwaps, version: VERSION, update: await update });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_resources",
    {
      title: "List Siro resources",
      description: "Pay-per-call tools on Siro: LLMs, image and audio models, web reading, on-chain data, tokenized stocks, prediction markets. Each has an id, a USD price and input fields.",
      inputSchema: { query: z.string().optional().describe("Filter by words in the name, summary or category.") },
    },
    async ({ query }) => {
      try {
        const q = query?.toLowerCase();
        const list = (await wm.resources()).filter((r: any) => !q || `${r.id} ${r.name} ${r.summary} ${r.category}`.toLowerCase().includes(q));
        return text(list.map((r: any) => ({ id: r.id, name: r.name, priceUsd: r.price, category: r.category, summary: r.summary, input: r.input ?? r.fields })));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_call",
    {
      title: "Call a Siro resource",
      description: "Run one Siro resource and pay its exact price over x402 from the local wallet, within the per-payment and daily caps. Failed calls are not charged, and the error shows the on-chain check (failTest: true fails on purpose to try it). If the wallet holds $SIRO it is quoted the holder price, and Siro's own data tools run free while the day's holder allowance lasts.",
      inputSchema: {
        resource: z.string().optional().describe("Resource id, e.g. market-brief, prediction-markets, stock-signal, flux-2-dev, llm-auto."),
        id: z.string().optional().describe("Same as resource."),
        input: z.record(z.string(), z.any()).optional().describe("Input fields for the resource."),
        network: NET,
        failTest: z.boolean().optional().describe("Fail on purpose after the payment is signed and verified: the tool is not run, nothing settles, and the answer includes this wallet's own on-chain check that the signed transfer was never used."),
      },
    },
    async ({ resource, id, input, network, failTest }) => {
      const tool = resource ?? id;
      if (!tool) return { isError: true, content: [{ type: "text" as const, text: 'Pass the tool id as "resource", e.g. {"resource":"gas-now","input":{}}.' }] };
      try {
        return result(await wm.call(tool, input ?? {}, { network, failTest }));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_holder",
    {
      title: "$SIRO holder status",
      description: "The local wallet's $SIRO balance on Robinhood Chain, its holder tier (1M $SIRO: 25% off every Siro tool and 10 free data runs a day; 10M: 50% and 30) and the free runs left today.",
      inputSchema: {},
    },
    async () => {
      try {
        return text(await wm.holder());
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_discover",
    {
      title: "Discover x402 services",
      description: "Search the open x402 index for third-party paid APIs (weather, search, enrichment, data…). Services marked payable accept USDG on Robinhood Chain or USDC on Solana, Base, Arbitrum or Polygon and can be called with siro_pay.",
      inputSchema: { query: z.string().min(2).describe("What you need, in a few words."), limit: z.number().int().min(1).max(20).optional() },
    },
    async ({ query, limit }) => {
      try {
        return text(await wm.discover(query, limit ?? 10));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_pay",
    {
      title: "Call and pay an x402 service",
      description: "Call any x402 URL (e.g. one found with siro_discover) and pay it if it answers 402, within the caps. GET sends input as query parameters, POST as a JSON body.",
      inputSchema: { url: z.string().url().startsWith("https://"), method: z.enum(["GET", "POST"]).optional(), input: z.record(z.string(), z.any()).optional(), network: NET },
    },
    async ({ url, method, input, network }) => {
      try {
        return result(await wm.pay(url, { method, input, network }));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_swap_quote",
    {
      title: "Quote a token swap",
      description: "Best route through the KyberSwap aggregator on Robinhood Chain or Base. Tokens: ETH, WETH, USDG, USDC, Robinhood stock tickers (TSLA…) or a 0x address. Amount is in units of the token you sell.",
      inputSchema: { from: z.string(), to: z.string(), amount: z.string().describe('e.g. "0.01"'), network: SWAP_NET },
    },
    async ({ from, to, amount, network }) => {
      try {
        const q = await wm.swapQuote(from, to, amount, network);
        return text({ network: q.network, pay: `${q.amountIn} ${q.tokenIn.symbol}`, receiveAbout: `${q.amountOut} ${q.tokenOut.symbol}`, amountInUsd: q.amountInUsd, amountOutUsd: q.amountOutUsd, costPct: q.impactPct, gasUsd: q.gasUsd, swapsEnabled: !!config().mcpSwaps });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_swap",
    {
      title: "Swap tokens",
      description: "Execute a swap from the local wallet (needs ETH for gas). Disabled unless the owner ran `siro limits --mcp-swaps on`. Always within the per-swap cap. Only swap when the user explicitly asked for this trade.",
      inputSchema: { from: z.string(), to: z.string(), amount: z.string(), network: SWAP_NET, slippagePct: z.number().min(0.05).max(5).optional().describe("Max slippage, default 1%.") },
    },
    async ({ from, to, amount, network, slippagePct }) => {
      if (!config().mcpSwaps) return failure(new SiroError("swaps_disabled", "Swaps from MCP are off. The wallet owner can enable them with `siro limits --mcp-swaps on`."));
      try {
        const q = await wm.swapQuote(from, to, amount, network);
        const r = await wm.swap(q, { slippageBps: Math.round((slippagePct ?? 1) * 100) });
        return text({ swapped: `${q.amountIn} ${q.tokenIn.symbol} → ~${q.amountOut} ${q.tokenOut.symbol}`, minimumOut: r.amountOutMin, tx: r.tx, approveTx: r.approveTx ?? null, network: q.network });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "siro_history",
    { title: "Spending history", description: "Recent payments and swaps made by this wallet.", inputSchema: { limit: z.number().int().min(1).max(200).optional() } },
    async ({ limit }) => text(spendLog().slice(-(limit ?? 30)).reverse()),
  );

  await server.connect(new StdioServerTransport());
  process.stderr.write(`Siro MCP ${VERSION} ready · wallet ${wm.address}\n`);
}
