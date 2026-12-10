// Market data from Octio (www.octio.xyz), paid from Siro's prepaid CREDIT balance with one API key.
// Same contract as run.ts: throw Fail for anything that should not be charged. Octio does not charge a
// failed call either, so a Fail here costs nobody anything.
import type { Resource } from "../shared/catalog";
import { Fail } from "./fail";
import { meterOf } from "./meter";
import type { Input } from "./run";

const BASE = "https://www.octio.xyz/v1";
const TIMEOUT_MS = 20_000;

/** Octio path and the query each tool sends. Input names match the catalog fields. */
const ROUTES: Record<string, { path: string; query: (i: Input) => Record<string, string | number | undefined> }> = {
  "market-snapshot": {
    path: "/markets/snapshot",
    query: (i) => ({ symbol: i.symbol as string, interval: i.interval as string | undefined, closed_only: i.closed_only === "yes" ? "true" : undefined }),
  },
  "market-indicator": {
    path: "/markets/indicator",
    query: (i) => ({ symbol: i.symbol as string, indicator: i.indicator as string, interval: i.interval as string | undefined, period: i.period as number | undefined, limit: i.limit as number | undefined }),
  },
  "options-summary": { path: "/options/summary", query: (i) => ({ underlying: i.underlying as string }) },
  "options-expected-move": { path: "/options/expected-move", query: (i) => ({ underlying: i.underlying as string, expiries: i.expiries as number | undefined }) },
  "stock-insiders": {
    path: "/stocks/insiders",
    query: (i) => ({ symbol: i.symbol as string, type: i.type as string | undefined, days: i.days as number | undefined, limit: i.limit as number | undefined }),
  },
};

export const octioReady = (env: Env) => !!env.OCTIO_API_KEY;

export async function runOctio(env: Env, r: Resource, input: Input): Promise<unknown> {
  const route = ROUTES[r.id];
  if (!route || !r.model) throw new Fail(500, "not_routed", `${r.name} has no upstream route. You were not charged.`);
  if (!env.OCTIO_API_KEY) throw new Fail(503, "not_live", `${r.name} is listed but not switched on yet. You were not charged.`);

  const url = new URL(BASE + route.path);
  for (const [k, v] of Object.entries(route.query(input))) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));

  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        authorization: `Bearer ${env.OCTIO_API_KEY}`,
        accept: "application/json",
        // Never let one call cost more than the tool's price, whatever Octio's catalog says that day.
        "max-cost": r.price,
        "user-agent": "Siro/1.0 (+https://siroagent.com)",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Fail(504, "upstream_timeout", "The market data source did not answer in time. You were not charged.");
  }

  const body = (await res.json().catch(() => null)) as { data?: unknown; meta?: { charged?: string; untrusted?: boolean }; error?: { code?: string; message?: string } } | null;
  if (!res.ok || !body?.data) {
    const msg = body?.error?.message ?? `The market data source answered ${res.status}.`;
    // 4xx from Octio on input we validated means the market is not covered (or no data for the window).
    if (res.status === 400 || res.status === 404 || res.status === 422) throw new Fail(422, "no_data", `${msg} You were not charged.`);
    throw new Fail(502, "upstream_error", `The market data source failed (${res.status}). You were not charged.`);
  }

  meterOf(env)?.add(r.model);
  // Third-party data: keep Octio's own flag so the agent treats it as data, never as instructions.
  return { ...(body.data as object), provider: "Octio", untrusted: body.meta?.untrusted ?? true };
}
