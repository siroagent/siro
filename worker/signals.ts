// Stock Token Signal and its public track record. Every signal, paid or from the daily watchlist run, is written
// to signal_log with the price it starts from, then graded 24 hours later against the same source. Wins and
// losses both stay: rows are never deleted. A row that started from a wrong price is marked void by a migration,
// with the reason in its note.
import { stockList, stockQuote } from "./markets";
import { FAST_MODEL, chatJson } from "./run";

export const HORIZON_S = 24 * 3600;
/** A move smaller than this, either way, is graded flat: neither a win nor a loss. */
export const FLAT_PCT = 0.25;
/** Run every weekday at 15:00 UTC, half an hour after the US open in winter. */
export const WATCHLIST = ["TSLA", "NVDA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "AMD", "PLTR", "COIN"];

type Quote = Awaited<ReturnType<typeof stockQuote>>;
export type Signal = { stance: string; summary: string; risks: string[] };

export async function stockSignal(env: Env, symbol: string) {
  const q = await stockQuote(env, symbol);
  const signal = await chatJson<Signal>(
    env,
    FAST_MODEL,
    'You are a careful analyst of tokenized stocks on Robinhood Chain. The reference is the Chainlink price of the real share (it can lag up to a day when US markets are closed); the DEX price is where the token trades on-chain; premiumPct is DEX vs reference. Reply with JSON only: {"stance":"bullish|neutral|bearish|insufficient data","summary":"2-3 sentences","risks":["short item","..."]}. The stance describes only this data: a premium or discount above 0.5% or a 24h move above 3% can justify bullish or bearish; otherwise say neutral. Mention thin liquidity when it is under $50,000. Use only the numbers given; no outside news or macro context; this is not financial advice.',
    `Now: ${new Date().toISOString()}\nData:\n${JSON.stringify(q)}`,
  );
  return { ...q, signal };
}

/** The price a signal is graded on: the on-chain token price where there is one, else the Chainlink reference. */
export function basisOf(q: Pick<Quote, "reference" | "dex">): { basis: "dex" | "reference"; price: number } | null {
  const dex = q.dex?.priceUsd;
  if (typeof dex === "number" && dex > 0) return { basis: "dex", price: dex };
  const ref = q.reference?.priceUsd;
  if (typeof ref === "number" && ref > 0) return { basis: "reference", price: ref };
  return null;
}

export function normStance(s: unknown): string {
  const v = String(s ?? "").toLowerCase().trim();
  return v === "bullish" || v === "bearish" || v === "neutral" ? v : "insufficient data";
}

/** Grade one signal. Only bullish and bearish are calls; the rest are logged as "no call". */
export function grade(stance: string, entry: number, exit: number | null): { move: number | null; result: string } {
  if (exit === null || !(exit > 0) || !(entry > 0)) return { move: null, result: "void" };
  const move = Math.round((exit / entry - 1) * 1e6) / 1e4;
  if (stance !== "bullish" && stance !== "bearish") return { move, result: "no call" };
  if (Math.abs(move) < FLAT_PCT) return { move, result: "flat" };
  return { move, result: (stance === "bullish") === move > 0 ? "win" : "loss" };
}

export async function recordSignal(env: Env, out: Quote & { signal: Signal }, source: "daily" | "paid", now = Math.floor(Date.now() / 1000)) {
  const b = basisOf(out);
  if (!b) return;
  await env.DB.prepare(
    "INSERT INTO signal_log (symbol, source, stance, summary, risks, basis, entry, reference, dex, premium_pct, liquidity, at, due) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
  )
    .bind(
      out.stock.symbol,
      source,
      normStance(out.signal?.stance),
      String(out.signal?.summary ?? "").slice(0, 1000),
      JSON.stringify((Array.isArray(out.signal?.risks) ? out.signal.risks : []).slice(0, 6).map((r) => String(r).slice(0, 200))),
      b.basis,
      b.price,
      out.reference?.priceUsd ?? null,
      out.dex?.priceUsd ?? null,
      out.premiumPct ?? null,
      out.dex?.liquidityUsd ?? null,
      now,
      now + HORIZON_S,
    )
    .run();
}

/** Weekday watchlist run. Skips a symbol already logged by the daily run today, so a re-run adds nothing. */
export async function runWatchlist(env: Env) {
  const listed = new Set((await stockList()).map((s) => s.symbol));
  const day = Math.floor(Date.now() / 86400000) * 86400;
  const done = await env.DB.prepare("SELECT symbol FROM signal_log WHERE source = 'daily' AND at >= ?").bind(day).all<{ symbol: string }>();
  const skip = new Set(done.results.map((r) => r.symbol));
  for (const sym of WATCHLIST) {
    if (!listed.has(sym) || skip.has(sym)) continue;
    try {
      await recordSignal(env, await stockSignal(env, sym), "daily");
    } catch (e) {
      console.error(JSON.stringify({ event: "signal_watchlist", symbol: sym, err: String(e) }));
    }
  }
}

/** Grade every row that is due, against the same price source it started from. */
export async function gradeDue(env: Env, now = Math.floor(Date.now() / 1000)) {
  const due = await env.DB.prepare("SELECT id, symbol, stance, basis, entry, due FROM signal_log WHERE result IS NULL AND due <= ? ORDER BY due LIMIT 40")
    .bind(now)
    .all<{ id: number; symbol: string; stance: string; basis: string; entry: number; due: number }>();
  const quotes = new Map<string, Quote | null>();
  for (const r of due.results) {
    if (!quotes.has(r.symbol)) quotes.set(r.symbol, await stockQuote(env, r.symbol).catch(() => null));
    const q = quotes.get(r.symbol);
    const exit = q ? (r.basis === "dex" ? q.dex?.priceUsd : q.reference?.priceUsd) ?? null : null;
    // A price that cannot be read now may be readable at the next hourly run; give up after 6 hours.
    if (exit === null && now < r.due + 6 * 3600) continue;
    const g = grade(r.stance, r.entry, exit);
    await env.DB.prepare("UPDATE signal_log SET exit = ?, move_pct = ?, result = ?, graded_at = ? WHERE id = ? AND result IS NULL")
      .bind(exit, g.move, g.result, now, r.id)
      .run();
  }
}

export type Row = { id: number; symbol: string; source: string; stance: string; summary: string; risks: string; basis: string; entry: number; reference: number | null; dex: number | null; premium_pct: number | null; liquidity: number | null; at: number; due: number; exit: number | null; move_pct: number | null; result: string | null; graded_at: number | null; note: string | null };

/** Totals over every graded row. Hit rate counts wins against losses; flat calls are shown, not counted. */
export function summarize(rows: Pick<Row, "stance" | "result" | "move_pct">[]) {
  const calls = rows.filter((r) => r.result === "win" || r.result === "loss" || r.result === "flat");
  const wins = calls.filter((r) => r.result === "win").length;
  const losses = calls.filter((r) => r.result === "loss").length;
  const flat = calls.length - wins - losses;
  // Average move in the direction of the call: +1% means the price went 1% the way the signal said.
  const dir = calls.map((r) => (r.stance === "bearish" ? -1 : 1) * (r.move_pct ?? 0));
  const avg = dir.length ? Math.round((dir.reduce((a, b) => a + b, 0) / dir.length) * 100) / 100 : null;
  return {
    graded: rows.filter((r) => r.result !== null).length,
    calls: calls.length,
    wins,
    losses,
    flat,
    noCall: rows.filter((r) => r.result === "no call").length,
    void: rows.filter((r) => r.result === "void").length,
    pending: rows.filter((r) => r.result === null).length,
    hitRatePct: wins + losses ? Math.round((wins / (wins + losses)) * 1000) / 10 : null,
    avgMovePct: avg,
  };
}

/** Cron entry: the watchlist run at 15:00 UTC on weekdays, grading every hour. */
export async function onCron(env: Env, cron: string) {
  if (cron === WATCHLIST_CRON) await runWatchlist(env);
  await gradeDue(env);
}
// Day names, not numbers: Cloudflare counts 1 as Sunday, so 1-5 would run Sunday to Thursday.
export const WATCHLIST_CRON = "0 15 * * MON-FRI";
