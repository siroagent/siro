// Discovery: find x402 services beyond Siro's own catalog, through the public x402
// Bazaar index (Coinbase CDP). Also a narrow relay so the web app can call those services
// despite CORS: it only forwards to URLs that discovery has returned, and it never signs or
// holds anything. The payment header comes from the visitor's browser.
import { PARTNER_ICONS } from "../shared/icons";
import { Hono } from "hono";
import { PAY_CHAINS } from "../shared/x402client";
import { Fail } from "./fail";
import { overLimit } from "./ratelimit";
import { clientIp, hashIp, originAllowed } from "./request";
import { searchListings } from "./sell";

const BAZAAR = "https://api.cdp.coinbase.com/platform/v2/x402/discovery";
const RELAY_MAX_BODY = 64_000;
const RELAY_MAX_RESPONSE = 2_000_000;
const SEEN_FOR = 14 * 86400;

/** Cuts long text at the last whole word before `max` characters, ending with an ellipsis. */
const clip = (s: string, max: number) => {
  if (s.length <= max) return s;
  const at = s.lastIndexOf(" ", max - 1);
  return `${(at > 0 ? s.slice(0, at) : s.slice(0, max)).replace(/[\s,;:(-]+$/, "")}…`;
};

export type Service = {
  url: string;
  method: string;
  name: string | null;
  description: string;
  /** Lowest price among the options Siro can pay, in USD. Null when none are payable. */
  priceUsd: number | null;
  networks: string[];
  payable: boolean;
  input: unknown;
  outputExample: unknown;
  icon: string | null;
  /** Set for a partner service Siro features: the partner's name. */
  featured?: string;
};

/** Partner x402 services Siro shows first when a search matches. Each one is probed for its real 402
 *  before it is shown, so a partner appears only while its endpoint is up and payable. */
export const FEATURED: { partner: string; name: string; url: string; method?: "GET" | "POST"; input?: Record<string, unknown>; words: string[];
  /** The address to probe when the service answers 402 only with an input. `url` stays the one shown and called. */
  probe?: string;
  /** POST only: the service refuses an empty body before it quotes, so `input` is sent when probing. */
  probeInput?: boolean;
  /** The partner's logo, as Siro's own copy in public/logos. */
  icon?: string;
  /** Shown instead of the 402's own description, which can be about the one input that was probed. */
  description?: string;
}[] = [
  {
    partner: "ApexFaucet",
    name: "Robinhood Chain launch feed with a real sell test",
    url: "https://apexfaucet.xyz/api/x402/robinhood-launch-feed",
    words: ["robinhood", "launch", "launches", "new token", "new tokens", "sell test", "can sell", "honeypot", "rug", "exit", "trap", "memecoin", "pool", "pools"],
  },
  // Lapis 2, Robinhood Chain partners. 402s read 1 Dec (UTC): Troya and Bucks take USDG on 4663.
  {
    partner: "Troya",
    name: "Pre-trade gate: buy and sell test, real taxes and price impact at your size",
    url: "https://troya.codes/api/gate/x402/check",
    input: { token: "0x... (Robinhood Chain token)", amountEth: "0.01" },
    words: ["pre trade", "before i buy", "before buying", "safe to buy", "is it safe", "honeypot", "can sell", "sell test", "buy tax", "sell tax", "taxes", "price impact", "gate"],
  },
  {
    partner: "Bucks",
    name: "Stock token pools: busiest pools, 24h volume, on-chain price vs the real stock",
    url: "https://bucks-check.vercel.app/stocks/pools",
    words: ["stock token", "stock tokens", "tokenized stock", "tokenized stocks", "stock pool", "stock pools", "stock premium", "on chain price", "real stock price"],
  },
  {
    partner: "Bucks",
    name: "Undertow: where a token's Uniswap v4 hook sends every trading fee, and who can change it",
    url: "https://bucks-check.vercel.app/undertow",
    input: { token: "0x...", chain: "rh" },
    words: ["hook", "hooks", "v4 hook", "uniswap v4", "fee split", "where fees go", "fee recipient", "trading fees", "who gets the fees"],
  },
  // 402 read 9 Dec (UTC): Omen takes 0.05 USDG on 4663, POST {"symbol"}, charged only when a call is delivered.
  {
    partner: "Omen",
    name: "Trade call on a Robinhood Chain stock token: BUY, SELL or WAIT with entry, invalidation and risk",
    url: "https://omenagent.com/api/ask/paid",
    method: "POST",
    input: { symbol: "NVDA" },
    words: ["omen", "trade call", "trade calls", "trading call", "buy or sell", "should i buy", "should i sell", "trade signal", "trade signals", "trading signal", "trading signals", "entry and invalidation"],
  },
  // 402 read 17 Dec (UTC): Scrooge takes 0.10 USDG on 4663, and answers 400 until a token is named.
  {
    partner: "Scrooge",
    name: "Rug scan of a Robinhood Chain token: who launched it, who bought first, what they still hold",
    url: "https://scrooge.exchange/api/agent",
    probe: "https://scrooge.exchange/api/agent?action=rugscan&token=SCROOGE",
    input: { action: "rugscan", token: "0x... (Robinhood Chain token)" },
    description: "Scans one Robinhood Chain token by address or symbol: the dev's earlier launches and holdings, buys in the launch block and first minute, who holds the liquidity, the top 10 wallets and the creator fee. Keep action set to rugscan.",
    words: ["scrooge", "rug", "rugs", "rug scan", "rug check", "rug pull", "rugpull", "rugged", "who launched", "dev wallet", "deployer", "first buyers", "launch block", "sniper", "snipers", "insider", "insiders", "bundle", "bundled", "top holders"],
  },
  // Paid once on 20 Dec (UTC): Zolva takes 0.03 USDG on 4663 (x402 v1) and answers 400 until strategy and markets are valid.
  {
    partner: "Zolva",
    name: "Backtest a trading strategy on Robinhood Chain markets, compared with holding",
    url: "https://zolvaagent.app/api/x402/v1/backtest",
    method: "POST",
    input: { strategy: "mean_reversion", markets: ["NVDA", "ETH"], days: 30, compact: true },
    probeInput: true,
    icon: `${PARTNER_ICONS}zolva.png`,
    description: "Replays momentum, mean_reversion or custom rules on 1 to 3 Zolva markets over the last 1 to 30 days of hourly closes: return against holding, maximum drawdown, win rate and trades, with 0.5% taken off every trade for fees and slippage. Past results only. A request it refuses is not charged.",
    words: ["zolva", "backtest", "backtests", "backtesting", "back test", "test a strategy", "test a trading strategy", "test my strategy", "strategy test", "mean reversion", "momentum strategy"],
  },
];
const PROBE_FOR = 600;
/** A failed probe (timeout, cold start, no payable 402) is retried after a minute, not after ten. */
const PROBE_RETRY = 60;

/** Seconds to keep a probe result: a payable service for PROBE_FOR, a miss only for PROBE_RETRY. */
export function probeTtl(svc: Service | null): number {
  return svc?.payable ? PROBE_FOR : PROBE_RETRY;
}

export function normalize(it: any): Service | null {
  if (!it?.resource || !/^https:\/\//.test(it.resource)) return null;
  const info = it.extensions?.bazaar?.info ?? {};
  const payable = (it.accepts ?? []).filter((a: any) => {
    const c = PAY_CHAINS.find((c) => c.caip === a.network || c.v1 === a.network);
    return c && a.scheme === "exact" && String(a.asset ?? "").toLowerCase() === c.stable.toLowerCase();
  });
  const price = payable.length ? Math.min(...payable.map((a: any) => Number(it.x402Version === 1 ? a.maxAmountRequired : a.amount) / 1e6)) : null;
  return {
    url: it.resource,
    method: String(info.input?.method ?? (info.input?.body ? "POST" : "GET")).toUpperCase(),
    name: it.serviceName ?? null,
    description: clip(String(it.description ?? it.extensions?.bazaar?.description ?? ""), 400),
    priceUsd: price !== null && Number.isFinite(price) ? price : null,
    networks: [...new Set((it.accepts ?? []).map((a: any) => String(a.network)))] as string[],
    payable: payable.length > 0,
    input: info.input?.body ?? info.input?.queryParams ?? null,
    outputExample: info.output?.example ?? null,
    icon: typeof it.iconUrl === "string" && it.iconUrl.startsWith("https://") ? it.iconUrl : null,
  };
}

/** Search the Bazaar. Payable services (USDG on Robinhood Chain; USDC on Solana, Base, Arbitrum, Polygon) come first. */
/** Seller listings on Siro first (they settle only on a result), then the Bazaar. When the Bazaar
 *  is down, listings that match are still returned. */
export async function discover(env: Env, query: string, limit = 12): Promise<Service[]> {
  const own = await searchListings(env, query, Math.min(limit, 5)).catch(() => [] as Service[]);
  const partners = await featured(env, query).catch(() => [] as Service[]);
  const first = [...own, ...partners];
  try {
    const rest = (await discoverBazaar(env, query, limit)).filter((s) => !first.some((f) => f.url === s.url));
    return [...first, ...rest].slice(0, limit);
  } catch (e) {
    if (first.length) return first.slice(0, limit);
    throw e;
  }
}

/** The featured partners a query is about: one of their words, as whole words. */
export function matchFeatured(query: string) {
  const q = ` ${query.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  return FEATURED.filter((f) => f.words.some((w) => q.includes(` ${w} `)));
}

/** Featured partners whose words match the query, each with the terms from its live 402. */
export async function featured(env: Env, query: string): Promise<Service[]> {
  const found = await Promise.all(
    matchFeatured(query).map(async (f): Promise<Service | null> => {
      const s = await probe(f.probe ?? f.url, f.method, f.probeInput ? f.input : undefined);
      return s?.payable ? { ...s, url: f.url, description: f.description ?? s.description, icon: f.icon ?? s.icon, method: f.method ?? s.method, input: s.input ?? f.input ?? null, name: `${f.name} (${f.partner})`, featured: f.partner } : null;
    }),
  );
  const out = found.filter((s): s is Service => s !== null);
  await remember(env, out);
  return out;
}

/** The service as its own 402 describes it, or null when it does not answer with a payable 402. */
async function probe(url: string, method: "GET" | "POST" = "GET", input: Record<string, unknown> = {}): Promise<Service | null> {
  const cache = caches.default;
  const key = new Request(`https://siroagent.com/__featured-probe?u=${encodeURIComponent(url)}`);
  const hit = await cache.match(key);
  if (hit) return (await hit.json()) as Service | null;
  const headers: Record<string, string> = { accept: "application/json", "user-agent": "SiroDiscovery/1.0 (+https://siroagent.com)" };
  if (method === "POST") headers["content-type"] = "application/json";
  const res = await fetch(url, { method, headers, body: method === "POST" ? JSON.stringify(input) : undefined, signal: AbortSignal.timeout(8_000) }).catch(() => null);
  let svc: Service | null = null;
  if (res?.status === 402) {
    let req: any = null;
    const header = res.headers.get("payment-required");
    try {
      req = header ? JSON.parse(atob(header)) : await res.json();
    } catch {
      req = null;
    }
    if (req?.accepts) {
      const r = typeof req.resource === "object" ? req.resource : {};
      svc = normalize({ ...req, resource: url, description: r.description ?? req.description, serviceName: r.serviceName ?? null });
    }
  }
  await cache.put(key, new Response(JSON.stringify(svc), { headers: { "content-type": "application/json", "cache-control": `max-age=${probeTtl(svc)}` } }));
  return svc;
}

/** Lets the relay forward to these services. */
async function remember(env: Env, list: Service[]) {
  if (!list.length) return;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch(
    list.map((s) =>
      env.DB.prepare(
        "INSERT INTO x402_services (url, method, name, description, price_usd, networks, payable, seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (url) DO UPDATE SET method = ?2, name = ?3, description = ?4, price_usd = ?5, networks = ?6, payable = ?7, seen_at = ?8",
      ).bind(s.url, s.method, s.name, s.description, s.priceUsd, s.networks.join(","), s.payable ? 1 : 0, now),
    ),
  );
}

async function discoverBazaar(env: Env, query: string, limit: number): Promise<Service[]> {
  // The index answers 400 above limit=20.
  const url = `${BAZAAR}/search?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit * 2, 10), 20)}`;
  const cache = caches.default;
  const key = new Request(url);
  let body: any;
  const hit = await cache.match(key);
  if (hit) body = await hit.json();
  else {
    let res: Response | null = null;
    for (let i = 0; i < 2 && !res?.ok; i++) {
      res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
      if (!res?.ok) console.error(JSON.stringify({ event: "discovery_failed", status: res?.status ?? "network", body: (await res?.text().catch(() => ""))?.slice(0, 200) }));
    }
    if (!res?.ok) throw new Fail(502, "discovery_unavailable", `The x402 index did not answer (${res?.status ?? "network"}).`);
    body = await res.json();
    await cache.put(key, new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "max-age=300" } }));
  }
  const all = ((body.resources ?? body.items ?? []) as any[]).map(normalize).filter((s): s is Service => !!s);
  const seen = new Set<string>();
  const list = all
    .filter((s) => !s.url.startsWith("https://siroagent.com/") && !seen.has(s.url) && seen.add(s.url))
    .sort((a, b) => Number(b.payable) - Number(a.payable))
    .slice(0, limit);
  await remember(env, list);
  return list;
}

export const discovery = new Hono<{ Bindings: Env }>();

const err = (e: unknown) => {
  if (e instanceof Fail) return { body: { error: { code: e.code, message: e.message } }, status: e.status };
  throw e;
};

discovery.get("/discover", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 200);
  if (q.length < 2) return c.json({ error: { code: "missing_query", message: "Add ?q= with what you need, e.g. ?q=weather" } }, 400);
  const ip = await hashIp(clientIp(c), c.env.IP_SALT);
  if ((await overLimit(c.env.DB, `disc:${ip}`, 120, 3600)).limited) return c.json({ error: { code: "rate_limited", message: "Too many searches. Try again later." } }, 429);
  try {
    const services = await discover(c.env, q, Math.min(Number(c.req.query("limit")) || 12, 20));
    c.header("Access-Control-Allow-Origin", "*");
    return c.json({ query: q, source: "Sold on Siro, featured partners, then the x402 Bazaar (Coinbase CDP)", services });
  } catch (e) {
    const { body, status } = err(e);
    return c.json(body, status);
  }
});

/** Forward one request to a discovered x402 service. Headers allowed through are listed. */
discovery.post("/relay", async (c) => {
  if (!originAllowed(c)) return c.json({ error: { code: "forbidden_origin", message: "The relay is for the Siro web app. Call services directly from code." } }, 403);
  const ip = await hashIp(clientIp(c), c.env.IP_SALT);
  if ((await overLimit(c.env.DB, `relay:${ip}`, 120, 3600)).limited) return c.json({ error: { code: "rate_limited", message: "Too many relayed calls. Try again later." } }, 429);
  const j = (await c.req.json().catch(() => null)) as { url?: string; method?: string; headers?: Record<string, string>; body?: string } | null;
  if (!j?.url || typeof j.url !== "string") return c.json({ error: { code: "invalid_body", message: "Send {url, method, headers, body}." } }, 400);
  const method = String(j.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") return c.json({ error: { code: "invalid_method", message: "GET or POST only." } }, 400);
  if (typeof j.body === "string" && j.body.length > RELAY_MAX_BODY) return c.json({ error: { code: "too_large", message: "Body over 64 KB." } }, 413);
  // The exact URL, or the same URL with a query string for GET services.
  const base = j.url.split("?")[0];
  const known = await c.env.DB.prepare("SELECT url FROM x402_services WHERE (url = ?1 OR url = ?2) AND seen_at > ?3 LIMIT 1")
    .bind(j.url, base, Math.floor(Date.now() / 1000) - SEEN_FOR)
    .first();
  if (!known) return c.json({ error: { code: "unknown_service", message: "Only services returned by Siro discovery can be relayed. Search for it first." } }, 403);

  const headers = new Headers({ "user-agent": "SiroRelay/1.0 (+https://siroagent.com)", accept: "application/json, */*;q=0.5" });
  for (const [k, v] of Object.entries(j.headers ?? {})) {
    if (["payment-signature", "x-payment", "content-type"].includes(k.toLowerCase()) && typeof v === "string" && v.length < 16_000) headers.set(k, v);
  }
  let res: Response;
  try {
    res = await fetch(j.url, { method, headers, body: method === "POST" ? (j.body ?? "") : undefined, redirect: "manual" });
  } catch {
    return c.json({ error: { code: "service_unreachable", message: "The service did not answer." } }, 502);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > RELAY_MAX_RESPONSE) return c.json({ error: { code: "too_large", message: "The service answered with more than 2 MB." } }, 502);
  const type = res.headers.get("content-type") ?? "";
  const text = /json|text|xml|javascript/.test(type) || !type;
  let bin = "";
  if (!text) for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const pass: Record<string, string> = {};
  for (const h of ["content-type", "payment-required", "payment-response", "x-payment-response"]) {
    const v = res.headers.get(h);
    if (v) pass[h] = v;
  }
  return c.json({ status: res.status, headers: pass, body: text ? new TextDecoder().decode(buf) : btoa(bin), encoding: text ? "text" : "base64" });
});
