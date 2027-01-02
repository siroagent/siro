import { Hono, type Context } from "hono";
import { FLAT_PCT, HORIZON_S, WATCHLIST, onCron, summarize, type Row as SignalRow } from "./signals";
import { FAILURES_MAX, listFailures } from "./failures";
import { holder } from "./holder";
import { secureHeaders } from "hono/secure-headers";
import { RESOURCES, byId } from "../shared/catalog";
import { agent } from "./agent";
import { discovery } from "./discover";
import { stockList } from "./markets";
import { cdpEnabled, cdpFetch } from "./cdp";
import { solanaCall, SOLANA_READS } from "./solana";
import { SOLANA_CRON, refreshSolanaQuote } from "./solana-quote";
import { refundStuck } from "./prepaid";
import { samplePrice, siroPayInfo } from "./siropay";
import { allRequirements, solanaTreasury } from "./x402";
import { confirmPending, outsideTeam } from "./proof";
import { marketHealth } from "./onchain";
import { doorAt } from "../shared/season";
import { TOKENS } from "../shared/swap";
import { mcp, serverCard } from "./mcp";
import { openapi } from "./openapi";
import { doorList, openDoor } from "./doors";
import { claimReward, rewardList } from "./rewards";
import { probeCredit } from "./credit";
import { Fail } from "./fail";
import { llmsTxt } from "./llms";
import { v1 } from "./v1";
import { sell } from "./sell";
import { RESULT_TTL_SECONDS } from "../shared/privacy";

const api = new Hono<{ Bindings: Env }>();

api.use("*", secureHeaders());
api.use("*", async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
});

api.get("/health", async (c) => {
  const db = await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>().catch(() => null);
  if (c.req.query("deep") === "1") {
    // CDP facilitator auth: one GET /supported with our JWT (no payment involved).
    let cdp: { configured: boolean; status?: number; base?: boolean; exact?: string[] } = { configured: cdpEnabled(c.env) };
    if (cdp.configured) {
      const res = await cdpFetch(c.env, "supported").catch(() => null);
      const j: any = await res?.json().catch(() => null);
      const exact: string[] = (j?.kinds ?? []).filter((k: any) => k.scheme === "exact" && Number(k.x402Version ?? 2) === 2).map((k: any) => String(k.network));
      const solanaFeePayers = (j?.kinds ?? []).filter((k: any) => String(k.network).startsWith("solana:5eyk")).map((k: any) => `v${k.x402Version}:${k.scheme}:${k.extra?.feePayer}`);
      cdp = { configured: true, status: res?.status ?? 0, base: exact.includes("eip155:8453"), exact, solanaFeePayers } as any;
    }
    const quote = (await allRequirements(c.env, 1000n)).map((r) => r.network);
    return c.json({ ok: db?.ok === 1, market: await marketHealth(c.env), cdp, networks: quote }, db ? 200 : 503);
  }
  return c.json({ ok: db?.ok === 1 }, db ? 200 : 503);
});

const LEDGER_MAX = 500;


/** New-wallet rewards: the 15 wallets, which ones claimed, and the transfer sent to each (shared/rewards.ts). */
api.get("/rewards", async (c) => c.json(await rewardList(c.env)));

/** Claim with a signed message: { address, signature } over claimMessage(address). Moves nothing on-chain. */
api.post("/rewards/claim", async (c) => {
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(await claimReward(c.env, body));
  } catch (e) {
    if (e instanceof Fail) return c.json({ error: e.code, message: e.message }, e.status);
    throw e;
  }
});

/** Winter doors: the open tool, the past ones, and how many calls are left today. */
api.get("/doors", async (c) => c.json(await doorList(c.env)));

/** Live numbers for the landing page. Nothing here is estimated. */
api.get("/stats", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT COUNT(*) AS calls, COALESCE(SUM(amount), 0) AS volume, COUNT(DISTINCT payer) AS payers FROM settlements WHERE pending = 0 AND asset IS NULL",
  ).first<{ calls: number; volume: number; payers: number }>();
  const last = await c.env.DB.prepare("SELECT resource, network, at FROM settlements ORDER BY at DESC LIMIT 1").first<{ resource: string; network: string; at: number }>();
  const shown = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM proofs").first<{ n: number }>();
  const perPayer = await c.env.DB.prepare(
    "SELECT lower(payer) AS payer, COUNT(*) AS calls, SUM(amount) AS amount, COUNT(DISTINCT date(at, 'unixepoch')) AS days FROM settlements WHERE pending = 0 AND asset IS NULL GROUP BY lower(payer)",
  ).all<{ payer: string; calls: number; amount: number; days: number }>();
  c.header("Cache-Control", "public, max-age=30");
  return c.json({
    resources: RESOURCES.length,
    networks: (await allRequirements(c.env, 1000n)).length,
    paidCalls: row?.calls ?? 0,
    volumeUsd: (row?.volume ?? 0) / 1e6,
    payers: row?.payers ?? 0,
    outside: outsideTeam(perPayer.results),
    last: last ?? null,
    // Where to check these numbers: every row with its transaction, and paid results shown in full.
    ledger: `/api/ledger?limit=${LEDGER_MAX}`,
    resultsShown: shown?.n ?? 0,
    proofs: "/api/proofs",
    failures: "/api/failures",
    burns: "/api/burns",
    // Calls paid by burning $SIRO. Not counted in paidCalls or volumeUsd above: a burn is not money coming in.
    siroPay: "/api/siro-pay",
  });
});

/**
 * Paid calls that failed after the payment was signed: none of them was charged, and each row names the on-chain
 * check that proves it. ?limit= up to 200 rows a page, ?before= (unix seconds) for older ones.
 */
api.get("/failures", async (c) => {
  const before = Number(c.req.query("before")) || Math.floor(Date.now() / 1000) + 1;
  const limit = Math.min(FAILURES_MAX, Math.max(1, Math.floor(Number(c.req.query("limit")) || 50)));
  c.header("Cache-Control", "public, max-age=20");
  return c.json({
    about: "Paid calls that failed after the payment was signed and verified. None settled and every nonce was released. kind: error (the tool returned an error), crash (an unexpected failure), settle (the transfer failed after the tool ran), test (a fail test the payer asked for with x-siro-fail-test). Check any row: authorizationState(payer, nonce) on the token returns false.",
    // The log went live with deploy 1b68a1b3. Failures before then (fail tests included) were not recorded.
    since: "2026-12-04T13:25:00Z",
    sinceNote: "Logging started at 13:25 UTC on 4 December 2026. Paid calls that failed before then are not listed.",
    ...(await listFailures(c.env, before, limit)),
  });
});

/** The public ledger: recent settlements and daily totals. Every row is an on-chain transfer anyway. */
api.get("/ledger", async (c) => {
  const before = Number(c.req.query("before")) || Math.floor(Date.now() / 1000) + 1;
  const limit = Math.min(LEDGER_MAX, Math.max(1, Math.floor(Number(c.req.query("limit")) || 50)));
  const rows = await c.env.DB.prepare(
    "SELECT s.id, s.resource, s.network, s.payer, s.amount, s.tx, s.ms, s.at, s.pending, s.asset, s.siro_wei AS siroWei, s.result_sha AS resultSha, s.result_bytes AS resultBytes, s.result_kind AS resultKind, s.forgotten_at AS forgottenAt, s.cost, p.tx IS NOT NULL AS shown FROM settlements s LEFT JOIN proofs p ON p.tx = s.tx WHERE s.at < ?1 ORDER BY s.at DESC, s.id DESC LIMIT ?2",
  )
    .bind(before, limit)
    .all<{ id: number; resource: string; network: string; payer: string; amount: number; tx: string; ms: number | null; at: number; pending: number; asset: string | null; siroWei: string | null; resultSha: string | null; resultBytes: number | null; resultKind: string | null; forgottenAt: number | null; cost: number | null; shown: number }>();
  const days = await c.env.DB.prepare(
    "SELECT date(at, 'unixepoch') AS day, COUNT(*) AS calls, SUM(amount) AS amount, COUNT(DISTINCT payer) AS payers FROM settlements WHERE at > ? AND pending = 0 AND asset IS NULL GROUP BY day ORDER BY day DESC",
  )
    .bind(Math.floor(Date.now() / 1000) - 30 * 86400)
    .all<{ day: string; calls: number; amount: number; payers: number }>();
  const all = await c.env.DB.prepare(
    "SELECT COUNT(*) AS calls, COALESCE(SUM(amount), 0) AS volume, COUNT(DISTINCT payer) AS payers, (SELECT COUNT(*) FROM settlements WHERE pending = 1) AS pending FROM settlements WHERE pending = 0 AND asset IS NULL",
  ).first<{ calls: number; volume: number; payers: number; pending: number }>();
  c.executionCtx.waitUntil(confirmPending(c.env));
  c.header("Cache-Control", "public, max-age=20");
  return c.json({
    // The whole table, so a page of rows can be checked against /api/stats. ?limit= up to 500 rows a page, ?before= for older ones.
    // Totals count confirmed transfers only; a broadcast that is not confirmed yet is listed with status "pending".
    totals: { paidCalls: all?.calls ?? 0, volumeUsd: (all?.volume ?? 0) / 1e6, payers: all?.payers ?? 0, pending: all?.pending ?? 0 },
    rows: rows.results.map(({ resultSha, resultBytes, resultKind, forgottenAt, shown, pending, cost, asset, siroWei, ...r }) => ({
      ...r,
      // Paid by burning $SIRO: asset "SIRO", usd is the tool's price, siro what was burned. Totals leave these out.
      asset: asset === "SIRO" ? "SIRO" : null,
      ...(asset === "SIRO" && siroWei ? { siro: (Number(BigInt(siroWei)) / 1e18).toString() } : {}),
      status: pending === 1 ? "pending" : pending === 2 ? "reverted" : "confirmed",
      usd: r.amount / 1e6,
      // What the call cost Siro upstream at the providers' published rates; null before 4 Dec 2026 or when unknown.
      costUsd: cost === null ? null : cost / 1e6,
      resultSha,
      resultBytes,
      resultKind,
      shown,
      // A row paid by a Siro team wallet links to the exact result it returned; other payers' results stay private.
      // forgottenAt: the payer deleted the stored result; the payment row and its fingerprint stay.
      result: resultSha ? { sha256: resultSha, bytes: resultBytes, kind: resultKind, ...(shown ? { url: `/api/proofs/${r.tx}` } : {}), ...(forgottenAt ? { forgottenAt } : {}) } : null,
    })),
    days: days.results.map((d) => ({ day: d.day, calls: d.calls, usd: d.amount / 1e6, payers: d.payers })),
  });
});

/** Paid calls from the Siro team's own wallets, with the full result each one returned. Newest first. */
api.get("/proofs", async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT s.id, s.resource, s.network, s.payer, s.amount, s.tx, s.ms, s.at, s.result_sha AS resultSha, s.result_bytes AS resultBytes, s.result_kind AS resultKind, p.result, p.cut FROM proofs p JOIN settlements s ON s.tx = p.tx ORDER BY s.at DESC LIMIT 12",
  ).all<{ id: number; resource: string; network: string; payer: string; amount: number; tx: string; ms: number | null; at: number; resultSha: string; resultBytes: number; resultKind: string; result: string; cut: number }>();
  c.header("Cache-Control", "public, max-age=30");
  return c.json({
    proofs: rows.results.map(({ amount, result, cut, ...r }) => ({ ...r, usd: amount / 1e6, cut: !!cut, result: safeJson(result) })),
  });
});
/** One paid result in full, by its transaction hash. sha256(JSON.stringify(result)) equals resultSha. */
api.get("/proofs/:tx", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT s.id, s.resource, s.network, s.payer, s.amount, s.tx, s.ms, s.at, s.result_sha AS resultSha, s.result_bytes AS resultBytes, s.result_kind AS resultKind, p.result, p.cut FROM proofs p JOIN settlements s ON s.tx = p.tx WHERE p.tx = ?",
  )
    .bind(c.req.param("tx"))
    .first<{ id: number; amount: number; result: string; cut: number; [k: string]: unknown }>();
  if (!row) return c.json({ error: "not_found", message: "No result is shown for this transaction. Only calls paid by a Siro team wallet are shown in full." }, 404);
  const { amount, result, cut, ...r } = row;
  c.header("Cache-Control", "public, max-age=300");
  return c.json({ ...r, usd: amount / 1e6, cut: !!cut, result: safeJson(result), check: "sha256 of JSON.stringify(result) equals resultSha" });
});
const safeJson = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

// Read-only Solana JSON-RPC for Siro wallets (web and CLI): a recent blockhash to sign a
// payment with, and balances. Only these methods.
api.post("/solana", async (c) => {
  const raw = await c.req.text();
  let body: any = null;
  try {
    body = raw.length <= 2000 ? JSON.parse(raw) : null;
  } catch {
    /* answered below */
  }
  if (!body || body.jsonrpc !== "2.0" || !SOLANA_READS.has(body.method) || !Array.isArray(body.params)) return c.json({ jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: `Allowed methods: ${[...SOLANA_READS].join(", ")}` } }, 400);
  const out = await solanaCall(c.env, body.method, body.params, body.id ?? 1);
  c.header("Access-Control-Allow-Origin", "*");
  return c.json(out, out.error ? 502 : 200);
});

api.route("/agent", agent);
api.route("/", holder);
api.route("/", discovery);
api.route("/", sell);

/** Swappable tokens: the common ones per network plus every Robinhood stock token. Free. */
api.get("/tokens", async (c) => {
  const net = c.req.query("network") === "base" ? "base" : "robinhood";
  const stocks = net === "robinhood" ? await stockList().catch(() => []) : [];
  c.header("Cache-Control", "public, max-age=3600");
  c.header("Access-Control-Allow-Origin", "*");
  return c.json({ network: net, tokens: [...TOKENS[net], ...stocks.map((s) => ({ symbol: s.symbol, name: s.name, address: s.address, decimals: null, kind: "stock" }))] });
});

const app = new Hono<{ Bindings: Env }>();

// One canonical host. www answers with a permanent redirect, path and query kept.
const CANONICAL = "siroagent.com";
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  if (url.hostname !== CANONICAL && url.hostname === `www.${CANONICAL}`) {
    url.hostname = CANONICAL;
    return c.redirect(url.toString(), 301);
  }
  // Dotfiles that slip into the build (a macOS .DS_Store lists file names) are never served; .well-known is.
  if (/\/\.(?!well-known\/)/.test(url.pathname)) return c.env.ASSETS.fetch(new URL("/__not-found__", url));
  await next();
  // Built files are cached for a year. One that is missing for a moment during a deploy must not be, or the browser
  // keeps the 404 and the page stays blank.
  if (url.pathname.startsWith("/assets/") && c.res.status === 404) {
    c.res = undefined; // Hono copies the old headers, the year of caching included, onto a replaced response
    c.res = new Response("Not found", { status: 404, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
  }
});

app.route("/api", api);
app.route("/v1", v1);
app.route("/mcp", mcp);

// Proves to the official MCP Registry that whoever publishes com.siroagent/* controls this domain.
// Public key only (var MCP_REGISTRY_PUBKEY); the signing key stays on the publisher's machine (mcp-registry/key.pem).
app.get("/.well-known/mcp-registry-auth", (c) => {
  const key = c.env.MCP_REGISTRY_PUBKEY;
  return key ? c.text(`v=MCPv1; k=ed25519; p=${key}`) : c.notFound();
});

// Glama ownership claim (var GLAMA_CLAIM), set once Glama hands one out. Must stay published after that.
app.get("/.well-known/glama.json", (c) => {
  const claim = c.env.GLAMA_CLAIM?.trim();
  // Glama tokens are glama_claim_ + 32 characters; anything else would publish a claim Glama rejects.
  if (!claim || !/^glama_claim_[A-Za-z0-9_-]{32}$/.test(claim)) return c.notFound();
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({ $schema: "https://glama.ai/mcp/schemas/connector.json", claim });
});

// OpenAPI contract for directories such as x402scan, generated from the catalog that prices the quotes.
app.get("/openapi.json", async (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Cache-Control", "public, max-age=600");
  return c.json(openapi(c.env, "1.0.0", await openDoor(c.env)));
});

// The first file a cold agent reads: every live tool with its price, how a call is paid, and what a failure costs.
app.get("/llms.txt", (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Cache-Control", "public, max-age=600");
  return c.text(llmsTxt(c.env, new URL(c.req.url).origin));
});

app.get("/.well-known/mcp/server-card.json", (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Cache-Control", "public, max-age=3600");
  return c.json(serverCard());
});

// The weekly buyback, burn and usage rebate (tools/buyback.mjs writes public/burns.json, checked on-chain).
app.get("/api/burns", async (c) => {
  const res = await c.env.ASSETS.fetch(new URL("/burns.json", c.req.url));
  return new Response(res.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
});

// Paying by burning $SIRO: whether it is on, the price it would use, this week's budget and every burn it took.
app.get("/api/siro-pay", async (c) => {
  const raw = (c.req.query("payer") ?? "").trim();
  c.header("Cache-Control", "no-store");
  c.header("Access-Control-Allow-Origin", "*");
  return c.json(await siroPayInfo(c.env, /^0x[0-9a-fA-F]{40}$/.test(raw) ? raw.toLowerCase() : null));
});

// Stock Token Signal track record: every signal with the price it started from and its grade 24 hours later.
app.get("/api/signals", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 200, 1), 1000);
  const rows = await c.env.DB.prepare("SELECT * FROM signal_log ORDER BY at DESC, id DESC LIMIT ?").bind(limit).all<SignalRow>();
  const all = await c.env.DB.prepare("SELECT stance, result, move_pct FROM signal_log").all<Pick<SignalRow, "stance" | "result" | "move_pct">>();
  c.header("Cache-Control", "public, max-age=120");
  c.header("Access-Control-Allow-Origin", "*");
  return c.json({
    rules: { horizonHours: HORIZON_S / 3600, flatBelowPct: FLAT_PCT, watchlist: WATCHLIST, watchlistRun: "weekdays 15:00 UTC", price: "on-chain DEX price of the token (volume-weighted median of its dollar pools, WETH pools when it has none), else the Chainlink reference; graded on the same source it started from" },
    summary: summarize(all.results),
    rows: rows.results.map((r) => ({ ...r, risks: safeList(r.risks) })),
  });
});
const safeList = (s: string) => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

// Clean URLs for the multi-page site.
const PAGES: Record<string, string> = { "/ask": "/ask.html", "/budget": "/budget.html", "/tools": "/tools.html", "/activity": "/activity.html", "/docs": "/docs.html", "/roadmap": "/shipped.html", "/siro": "/siro.html", "/guides/memoria": "/guide-memoria.html", "/guides/leeway-budget": "/guide-leeway.html", "/sell": "/sell.html", "/start": "/start.html", "/signals": "/signals.html", "/rewards": "/rewards.html", "/privacy": "/privacy.html" };
for (const [path, file] of Object.entries(PAGES)) {
  app.get(path, (c) => c.env.ASSETS.fetch(new URL(file, c.req.url)));
}
// The tool page is one shell; an id that is not in the catalog still gets it (it says so) but with a 404.
app.get("/tools/:id", async (c) => {
  const page = await c.env.ASSETS.fetch(new URL("/tools.html", c.req.url));
  return byId(c.req.param("id")) ? page : new Response(page.body, { status: 404, headers: page.headers });
});

// One page shows any seller listing; it fetches the listing itself and says so when there is none.
app.get("/sell/:id", (c) => c.env.ASSETS.fetch(new URL("/sell.html", c.req.url)));

// The pages were renamed on 15 Nov 2026 (App → Ask, Wallet → Budget, Resources → Tools, Ledger → Activity,
// Roadmap → Shipped, and back to Roadmap on 5 Dec 2026). Old links keep working: path rewritten, query kept, the browser keeps any #anchor.
const MOVED: Record<string, string> = { "/app": "/ask", "/wallet": "/budget", "/resources": "/tools", "/ledger": "/activity", "/shipped": "/roadmap" };
// Exact prefixes only: a pattern route here once matched /img/05-wallet-plate.webp and looped.
const moveTo = (c: Context, from: string, to: string) => {
  const url = new URL(c.req.url);
  url.pathname = to + url.pathname.slice(from.length);
  return c.redirect(url.toString(), 301);
};
for (const [from, to] of Object.entries(MOVED)) {
  app.get(`${from}.html`, (c) => c.redirect(to, 301));
  app.get(from, (c) => moveTo(c, from, to));
  app.get(`${from}/*`, (c) => moveTo(c, from, to));
}

// Generated media kept in R2. Range requests are honoured so video can seek.
app.get("/media/*", async (c) => {
  const key = c.req.path.slice("/media/".length);
  if (!c.env.MEDIA || !/^[\w./-]{1,200}$/.test(key) || key.includes("..")) return c.notFound();
  const obj = await c.env.MEDIA.get(key, { range: c.req.raw.headers, onlyIf: c.req.raw.headers });
  if (!obj) return c.text("This result was deleted, or it is older than 7 days and has expired.", 404);
  // Results are kept for RESULT_TTL_DAYS. The bucket's lifecycle rule deletes them too, but it can run late,
  // so an older file is refused here the moment it expires.
  if (Date.now() - obj.uploaded.getTime() > RESULT_TTL_SECONDS * 1000) return c.text("This result is older than 7 days and has expired.", 410);
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set("cache-control", "private, max-age=3600");
  h.set("x-robots-tag", "noindex");
  h.set("etag", obj.httpEtag);
  h.set("accept-ranges", "bytes");
  h.set("access-control-allow-origin", "*");
  if (!("body" in obj)) return new Response(null, { status: 304, headers: h });
  const r = obj.range as { offset?: number; length?: number } | undefined;
  if (r && (r.offset || (r.length !== undefined && r.length < obj.size))) {
    const start = r.offset ?? 0;
    const end = start + (r.length ?? obj.size - start) - 1;
    h.set("content-range", `bytes ${start}-${end}/${obj.size}`);
    return new Response(obj.body, { status: 206, headers: h });
  }
  return new Response(obj.body, { headers: h });
});

// A sub-app's notFound is not used once it is mounted, and the API middleware cannot set headers on a
// static-asset response, so unknown API paths are answered before the static files below.
app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

// The link preview image. While a door can be open it is the winter one, which shows the door price.
app.get("/og.jpg", (c) => c.env.ASSETS.fetch(new URL(doorAt(Date.now()) === null ? "/og.jpg" : "/og-winter.jpg", c.req.url)));

// Everything else is a static file (the worker now runs first on every path, for the redirect above).
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((err, c) => {
  console.error(JSON.stringify({ event: "unhandled", path: c.req.path, err: err.stack ?? String(err) }));
  return c.req.path.startsWith("/api/") || c.req.path.startsWith("/v1/") ? c.json({ error: "internal" }, 500) : c.text("Something broke on our side.", 500);
});

export default {
  fetch: app.fetch,
  // Every minute: the Solana half of a quote (worker/solana-quote.ts). Weekdays and hourly: the Stock
  // Token Signal track record (worker/signals.ts).
  scheduled(event, env, ctx) {
    const owner = solanaTreasury(env);
    const job = event.cron !== SOLANA_CRON ? onCron(env, event.cron) : owner && cdpEnabled(env) ? refreshSolanaQuote(env, owner) : Promise.resolve();
    // Every minute too: the $SIRO price log behind $SIRO quotes (worker/siropay.ts).
    if (event.cron === SOLANA_CRON) ctx.waitUntil(samplePrice(env).catch((e) => console.error(JSON.stringify({ event: "siro_price", err: String(e).slice(0, 200) }))));
    // And prepaid calls whose worker died get their price back (worker/prepaid.ts).
    if (event.cron === SOLANA_CRON) ctx.waitUntil(refundStuck(env).catch((e) => console.error(JSON.stringify({ event: "prepaid_refund", err: String(e).slice(0, 200) }))));
    // And while image, video and audio tools are paused for credit: has Replicate been topped up? (worker/credit.ts)
    if (event.cron === SOLANA_CRON) ctx.waitUntil(probeCredit(env, event.scheduledTime).catch((e) => console.error(JSON.stringify({ event: "credit_probe_failed", err: String(e).slice(0, 200) }))));
    ctx.waitUntil(job.catch((e) => console.error(JSON.stringify({ event: "cron", cron: event.cron, err: String(e) }))));
  },
} satisfies ExportedHandler<Env>;
