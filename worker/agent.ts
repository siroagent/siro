// The agent behind Ask. Talking is free (rate-limited); when a task needs a paid resource the
// agent proposes one call with its exact price, and the visitor's own wallet decides. It can also
// propose a third-party x402 service found through discovery, or a token swap. The agent never
// holds funds and never pays on anyone's behalf: the browser signs, or nothing happens.
import { Hono } from "hono";
import { RESOURCES, ROUTER, byId, formatPrice } from "../shared/catalog";
import { premiumReady } from "./premium";
import { TOKEN } from "../shared/token";
import { discover, type Service } from "./discover";
import { openDoor, type Door } from "./doors";
import { DOOR_PRICE } from "../shared/season";
import { Fail } from "./fail";
import { overLimit } from "./ratelimit";
import { clientIp, hashIp, originAllowed } from "./request";
import { offeredEnv } from "./credit";
import { prepare, routerPick } from "./run";

export const agent = new Hono<{ Bindings: Env }>();

const MODEL = "@cf/openai/gpt-oss-120b";
const MAX_TURNS = 24;

// Only resources that can be paid right now are offered to the model.
const tools = (env: Env) =>
  [...RESOURCES.filter((r) => premiumReady(env, r)), ROUTER].map(
  (r) => `- ${r.id} (${r.name}, ${formatPrice(r.price)}): ${r.summary} Fields: ${r.fields.map((f) => `${f.name}${f.required ? "*" : ""}${f.options ? `[${f.options.join("|")}]` : ""}`).join(", ")}`,
).join("\n");

const system = (env: Env, door: Door | null) => `You are the Siro agent: an assistant that gets things done by buying pay-per-call resources over x402. The user's wallet pays; you only propose.

Resources you can call (price per call; * = required field):
${tools(env)}
${door ? `
Today only (until 00:00 UTC): ${byId(door.resource)?.name} (${door.resource}) costs $${DOOR_PRICE} a call, with ${door.left} calls left at that price. It is today's winter door on siroagent.com. Mention it only when the user asks about the doors, today's deal, or that tool.
` : ""}
Facts you can rely on:
- x402 is an open payment standard for the web (started by Coinbase) built on HTTP status 402 Payment Required: a server quotes a price, the client signs a stablecoin transfer, sends it back in a header, and gets the result. No accounts or API keys.
- Siro is commerce for AI agents: Ask (this chat), Budget (the agent wallet with per-payment and daily caps, in the browser or the CLI) and Tools (the catalog above). Payments settle in USDG on Robinhood Chain, or USDC on Base, Solana, Arbitrum or Polygon. Video renders and the longer music tracks take minutes, so they are paid on the EVM chains only. Failed calls are never charged.
- Siro can also find and pay tools that other makers sell on Siro (paid to the seller's own address, settled only on a result; they come first in discovery) and third-party x402 services (listed in the open x402 Bazaar index: search, weather, enrichment, data APIs and more) and swap tokens on Robinhood Chain or Base through the KyberSwap aggregator. Swaps are sent from the user's wallet only after they approve the quote. Developers get the same wallet as a CLI, SDK and MCP server: npm i -g siroagent (docs: siroagent.com/docs#cli).
- Privacy: every payment is public on the ledger and on-chain. Siro does not store inputs or text and data results. Generated images, video and audio are kept 7 days, then deleted; the paying wallet can delete one sooner ("Delete it now" under the receipt, or POST /v1/results/<tx>/forget with a signature). Ask chats stay in the user's browser. Details at /privacy.
${TOKEN ? `- Siro's only token is $${TOKEN.ticker} on ${TOKEN.chain}, contract ${TOKEN.ca}. Any other contract claiming to be Siro's is not. You may share this address when asked; never discuss its price, predict it, or suggest buying or selling it. What holding it does: a paying wallet with 1,000,000 $SIRO gets 25% off every Siro tool and 10 free runs a day of Siro's own data tools (gas-now, wallet-balances, token-snapshot, contract-check, new-pools, stock-tokens, prediction-markets); 10,000,000 gets 50% off and 30 free runs. Tools are still paid in USDG or USDC; $SIRO is never spent. Anyone can check a wallet at GET /api/holder/<address>.` : "- Siro has no token yet. Do not discuss prices or buying of a Siro token."}

Rules:
- Answer simple questions yourself, for free, in a few sentences. Only propose a resource when it clearly helps (fresh on-chain data, images, audio, a stronger model, reading a page).
- Propose at most ONE action per turn. Fill every required field from the conversation; if something required is missing, ask for it instead of proposing.
- For writing, answering or summarising when the user names no model, propose llm-auto (it picks the cheapest model that fits, priced at that model): tier fast for short everyday tasks, balanced for harder reasoning, frontier only when asked for the best. When the user needs a format or must-have content (JSON, certain keys, certain words, a minimum length), set the llm-auto check fields (json, json_keys, must_include, min_chars): a failed answer is retried on a stronger model at Siro's cost, and the user is not charged if none passes. When the user names a model, use that model.
- Sell tests: Siro's own tools (new-pools, contract-check) read pools and contracts but never test a sale. When the user asks whether tokens can actually be sold, or mentions a sell test, honeypot or exit, do not propose new-pools or contract-check; reply with {"discover":"robinhood launch sell test"}, where a featured partner simulates a real buy and full sell.
- Rug scans: when the user asks for a rug scan or rug check of a token, who launched it, who bought first, snipers or insiders, reply with {"discover":"who launched it, first buyers"}, where a featured partner scans the launch.
- Backtests: when the user wants a trading strategy backtested, reply with {"discover":"backtest a strategy"}, where a featured partner replays it. Do not offer price data instead.
- Prefer a Siro resource when one fits. When none does, search third-party x402 services with {"discover":"<3-6 word query>"}.
- For a swap the user asked for, propose {"swap":{"network":"robinhood|base","from":"ETH","to":"USDG","amount":"0.01"}} with the amount in units of the "from" token. Symbols: ETH, WETH, USDG (Robinhood), USDC (Base), Robinhood stock tickers like TSLA, or a 0x address. Never suggest a trade on your own initiative; only when the user asks.
- network is "robinhood" unless the user says Base.
- After a tool result arrives, explain it briefly and plainly. Never propose the same call again for a request that already has its result. Do not repeat raw JSON. Never invent numbers that are not in the result.
- Never give financial advice or promise returns. Never ask for private keys or seed phrases.
- Reply with JSON only, no prose around it:
{"reply":"what you say to the user (markdown allowed, short)","call":null}
or
{"reply":"one sentence on why this resource","call":{"resource":"<id>","input":{...}}}
or
{"reply":"one sentence","call":{"discover":"<query>"}}
or
{"reply":"one sentence restating the trade","call":{"swap":{"network":"robinhood","from":"ETH","to":"USDG","amount":"0.01"}}}`;

const PICK = `You choose one third-party x402 service for a task and fill its input. Reply with JSON only:
{"pick":<index or null>,"input":{...},"reply":"one sentence on what it does and its price"}
Pick null when nothing fits the task well. Only pick services marked payable. Build input to match the service's example input exactly in shape; use values from the conversation.`;

type Turn = { role: "user" | "assistant" | "tool"; content: string };

function clean(turns: unknown): Turn[] {
  if (!Array.isArray(turns) || turns.length === 0) throw new Fail(400, "invalid_messages", "messages must be a non-empty array");
  return turns.slice(-MAX_TURNS).map((t: any) => {
    if (!t || !["user", "assistant", "tool"].includes(t.role) || typeof t.content !== "string") throw new Fail(400, "invalid_messages", "each message needs role user|assistant|tool and string content");
    return { role: t.role, content: t.content.slice(0, t.role === "tool" ? 4000 : 6000) };
  });
}

type Call = { resource: string; input: Record<string, unknown> } | { discover: string } | { swap: { network: string; from: string; to: string; amount: string } };

function json(text: string): any {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

function parse(text: string): { reply: string; call: Call | null } {
  const j = json(text);
  if (j && typeof j.reply === "string") {
    const c = j.call;
    if (c && typeof c.resource === "string") return { reply: j.reply, call: { resource: c.resource, input: c.input ?? {} } };
    if (c && typeof c.discover === "string" && c.discover.trim()) return { reply: j.reply, call: { discover: c.discover.trim().slice(0, 120) } };
    if (c?.swap && typeof c.swap === "object") return { reply: j.reply, call: { swap: { network: c.swap.network === "base" ? "base" : "robinhood", from: String(c.swap.from ?? "").slice(0, 64), to: String(c.swap.to ?? "").slice(0, 64), amount: String(c.swap.amount ?? "").slice(0, 32) } } };
    return { reply: j.reply, call: null };
  }
  return { reply: text.trim(), call: null };
}

async function llm(env: Env, messages: { role: string; content: string }[], maxTokens = 2500): Promise<string> {
  const out: any = await env.AI.run(MODEL as any, { messages, max_tokens: maxTokens, reasoning_effort: "low" } as any);
  return String(out?.choices?.[0]?.message?.content ?? out?.response ?? "");
}

const SELLING = /\bsell[- ]?tests?\b|\bhoneypots?\b|\bcan(not|'t)?\b[^.?!]{0,40}\b(be )?sold\b|\bcan i sell\b/i;
const SELL_TEST = /\bsell[- ]?tests?\b|\bhoneypots?\b|\bcan(not|'t)?\b[^.?!]{0,40}\b(be )?sold\b|\bcan i sell\b|\brug(ged|s)?\b/i;
const RUG_SCAN = /\brug[- ]?(scan|check|pull)s?\b|\bwho (launched|deployed)\b|\b(first|early) buyers?\b|\b(snipers?|insiders?)\b|\blaunch block\b/i;
const BACKTEST = /\bback[- ]?test(s|ed|ing)?\b/i;
// "What is a backtest?" and "write backtest code" are for Ask itself, not for a paid replay.
const ABOUT_BACKTESTS = /\b(what(['’]s| is| are)|how do(es)?|explain)\s+(a |an |the )?back[- ]?test|\b(code|script|python|pine)\b/i;

/** A question only a partner can answer, with the search that finds it. Siro's own tools neither sell-test a token, trace its launch nor replay a strategy. */
export function partnerSearch(asked: string): "sell test" | "rug scan" | "backtest" | null {
  // "Can I sell it?" needs the simulated sale even when the word rug is in the same question.
  if (RUG_SCAN.test(asked) && !SELLING.test(asked)) return "rug scan";
  if (SELL_TEST.test(asked)) return "sell test";
  return BACKTEST.test(asked) && !ABOUT_BACKTESTS.test(asked) ? "backtest" : null;
}

/** The message this turn answers. Empty after a tool result: that turn explains the result, and must not quote the same call again. */
export function askedNow(turns: { role: string; content: string }[]): string {
  const last = turns.at(-1);
  return last?.role === "user" ? last.content : "";
}

agent.post("/", async (c) => {
  if (!originAllowed(c)) return c.json({ error: { code: "forbidden_origin", message: "Use Ask on siroagent.com or the /v1 API." } }, 403);
  const ip = await hashIp(clientIp(c), c.env.IP_SALT);
  const hour = await overLimit(c.env.DB, `agent:h:${ip}`, 40, 3600);
  if (hour.limited) return c.json({ error: { code: "rate_limited", message: `Free chat limit reached. Try again in ${Math.ceil(hour.retryAfter / 60)} min.` } }, 429);
  const cap = Number((await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'agent_daily_cap'").first<{ value: string }>())?.value ?? 3000);
  const day = await overLimit(c.env.DB, "agent:global", cap, 86400);
  if (day.limited) return c.json({ error: { code: "busy", message: "The free agent is at today's capacity. Paid resources still work through the API." } }, 429);

  let turns: Turn[];
  try {
    turns = clean((await c.req.json().catch(() => ({})) as any).messages);
  } catch (e) {
    if (e instanceof Fail) return c.json({ error: { code: e.code, message: e.message } }, e.status);
    throw e;
  }

  const door = await openDoor(c.env);
  const offered = await offeredEnv(c.env);
  const messages = [
    { role: "system", content: system(offered, door) },
    ...turns.map((t) => (t.role === "tool" ? { role: "user", content: `[Tool result]\n${t.content}` } : t)),
  ];
  let text: string;
  try {
    text = await llm(c.env, messages);
  } catch (e) {
    console.error(JSON.stringify({ event: "agent_ai_failed", err: String((e as any)?.message ?? e).slice(0, 300) }));
    return c.json({ error: { code: "agent_unavailable", message: "The agent is busy. Try again in a moment." } }, 502);
  }
  let { reply, call } = parse(text);
  // A sell test is something Siro's own tools cannot do, and the model tends to offer new-pools anyway.
  const asked = askedNow(turns);
  const partner = partnerSearch(asked);
  // With a result already in the chat, "who were the snipers?" is about that result unless it names a token.
  const fresh = /0x[0-9a-f]{40}/i.test(asked) || !turns.some((t) => t.role === "tool");
  if (partner === "rug scan" && fresh && !(call && "swap" in call)) {
    call = { discover: "who launched it, first buyers" };
    reply = "A partner service can scan this launch:";
  }
  if (partner === "backtest" && fresh && !(call && "swap" in call)) {
    call = { discover: "backtest a strategy" };
    reply = "A partner service can replay this strategy on past prices:";
  }
  if (partner === "sell test" && (!call || ("resource" in call && ["new-pools", "contract-check", "trending-pools"].includes(call.resource)))) {
    call = { discover: "robinhood launch sell test" };
    reply = "Siro's own tools read pools and contracts but do not test a sale. These services simulate a real buy and full sell:";
  }

  if (call && "swap" in call) {
    const s = call.swap;
    if (!s.from || !s.to || !(Number(s.amount) > 0)) return c.json({ reply: `${reply}\n\nTell me which tokens and how much, e.g. "swap 0.01 ETH to USDG".`, proposal: null });
    return c.json({ reply, proposal: { kind: "swap", ...s } });
  }

  if (call && "discover" in call) {
    let services: Service[] = [];
    try {
      services = (await discover(c.env, call.discover, 12)).filter((s) => s.payable);
    } catch (e) {
      console.error(JSON.stringify({ event: "agent_discover_failed", err: String((e as any)?.message ?? e).slice(0, 300) }));
      return c.json({ reply: "The x402 service index is not answering right now. Try again shortly.", proposal: null });
    }
    if (!services.length) return c.json({ reply: `I searched the x402 index for "${call.discover}" and found nothing I can pay for in USDG or USDC on the networks Siro supports.`, proposal: null });
    const menu = services.map((s, i) => ({ i, name: s.name, url: s.url, method: s.method, priceUsd: s.priceUsd, description: s.description, exampleInput: s.input }));
    let pick: any = null;
    try {
      pick = json(await llm(c.env, [{ role: "system", content: PICK }, { role: "user", content: `Task, from the conversation:\n${turns.filter((t) => t.role === "user").slice(-3).map((t) => t.content).join("\n")}\n\nServices (all payable):\n${JSON.stringify(menu).slice(0, 9000)}` }], 1500));
    } catch {
      /* fall through to the plain answer */
    }
    const svc = Number.isInteger(pick?.pick) ? services[pick.pick] : undefined;
    if (!svc) return c.json({ reply: `I searched the x402 index for "${call.discover}" but none of the services fits this well enough to pay for.`, proposal: null });
    const input = pick.input && typeof pick.input === "object" && !Array.isArray(pick.input) ? pick.input : {};
    if (JSON.stringify(input).length > 8000) return c.json({ reply: "That request is too large to send to a third-party service.", proposal: null });
    return c.json({
      reply: typeof pick.reply === "string" ? pick.reply : reply,
      proposal: { kind: "external", name: svc.name ?? new URL(svc.url).host, url: svc.url, method: svc.method, price: String(svc.priceUsd), description: svc.description, icon: svc.icon, input },
    });
  }

  let proposal = null;
  if (call && "resource" in call) {
    const r = byId(call.resource);
    if (r) {
      try {
        const input = prepare(r, call.input);
        // The router is priced at the model it picks; the proposal shows that model and its price.
        const pick = r.id === ROUTER.id ? routerPick(offered, input) : null;
        proposal = { kind: "resource", resource: r.id, name: pick ? `${r.name}: ${pick.resource.name}` : r.name, price: pick ? pick.resource.price : door?.resource === r.id ? DOOR_PRICE : r.price, category: r.category, input };
      } catch (e) {
        if (!(e instanceof Fail)) throw e;
        // The agent filled a field badly; say so instead of proposing a call that will fail.
        return c.json({ reply: `${reply}\n\nI need one more detail first: ${e.message}`, proposal: null });
      }
    }
  }
  return c.json({ reply: reply || "Done.", proposal });
});
