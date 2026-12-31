// A second host for an image tool while Replicate refuses Siro's jobs. TensorGrid sells the same model over
// x402, so Siro pays per image in USDG on Robinhood Chain from a small wallet that holds nothing else.
// Off unless TENSORGRID_BACKUP is "on" and the wallet key is set.
import { privateKeyToAccount } from "viem/accounts";
import type { Resource } from "../shared/catalog";
import { X402Error, x402fetch, type Hex, type Signer } from "../shared/x402client";
import { alertOwner } from "./alert";
import { Fail } from "./fail";
import { meterOf } from "./meter";

const API = "https://api.tensorgrid.run/api/v1/x402/";
/** The most Siro signs for one image, per model. TensorGrid charges 5,500 and 33,000; a higher price is refused, not paid. */
const MAX_UNITS: Record<string, number> = { "z-image-turbo": 6_000, "flux-2-pro": 36_000 };
const DEFAULT_DAILY_USD = 1;
const DEADLINE_MS = 80_000;
const SPENT = "backup_spent:";
const SIZE_OF: Record<string, string> = { "1:1": "square_hd", "16:9": "landscape_16_9_hd", "9:16": "portrait_16_9", "4:3": "landscape_4_3", "3:4": "portrait_4_3" };

const spentKey = () => SPENT + new Date().toISOString().slice(0, 10);

function dailyUnits(env: Env): number {
  const usd = env.TENSORGRID_DAILY_USD === undefined ? DEFAULT_DAILY_USD : Number(env.TENSORGRID_DAILY_USD);
  return usd > 0 ? Math.round(usd * 1e6) : 0;
}

const maxUnits = (r: Resource): number => MAX_UNITS[r.backup?.model ?? ""] ?? Infinity;

/** Whether this tool has a second host that is switched on, with a daily budget that covers at least one image. */
export const backupOn = (env: Env, r: Resource): boolean => maxUnits(r) <= dailyUnits(env) && env.TENSORGRID_BACKUP === "on" && /^0x[0-9a-f]{64}$/i.test(env.TENSORGRID_WALLET_KEY ?? "");

/** What is left of today's budget, in USD. An unreadable database counts as nothing left. */
export async function backupUsdLeft(env: Env): Promise<number> {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?1").bind(spentKey()).first<{ value: string }>();
    return Math.max(0, dailyUnits(env) - Number(row?.value ?? 0)) / 1e6;
  } catch {
    return 0;
  }
}

/** Whether today's budget still covers one more image from this tool. */
export const backupBudgetLeft = async (env: Env, r: Resource): Promise<boolean> => maxUnits(r) <= Math.round((await backupUsdLeft(env)) * 1e6);

/** Counts a payment before it is signed, in one statement, so calls at the same moment cannot pass the budget. */
async function reserve(env: Env, units: number): Promise<boolean> {
  const cap = dailyUnits(env);
  if (units > cap) return false;
  const { meta } = await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + ?3 AS TEXT) WHERE CAST(value AS INTEGER) + ?3 <= ?4",
  ).bind(spentKey(), String(units), units, cap).run();
  return !!meta.changes;
}

/** Ends the day's budget when TensorGrid will not take the payment, so the tool shows as paused instead of failing call after call. */
async function closeToday(env: Env, why: string): Promise<void> {
  try {
    const cap = dailyUnits(env);
    const { meta } = await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2 WHERE CAST(value AS INTEGER) < ?3",
    ).bind(spentKey(), String(cap), cap).run();
    if (meta.changes) await alertOwner(env, "Siro: the TensorGrid backup stopped", `${why}\n\nSiro stopped using the backup until 00:00 UTC. Check the USDG balance of the backup wallet on Robinhood Chain. Nobody was charged for the failed call.`);
  } catch (e) {
    console.error(JSON.stringify({ event: "backup_close_failed", err: String(e).slice(0, 200) }));
  }
}

const failedRun = () => new Fail(502, "model_failed", "The model did not answer. You were not charged.");
const outOfBudget = (r: Resource) => new Fail(503, "tool_paused", `${r.name} is paused: the company that hosts this model is not taking Siro's jobs, and today's backup budget is used up. You were not charged.`);

/** Buys one image and returns its URL. Never retried: a second try could pay twice. */
export async function runBackup(env: Env, r: Resource, input: { prompt?: unknown; aspect?: unknown }, signer?: Signer): Promise<string> {
  const deadline = Date.now() + DEADLINE_MS;
  // Redirects are not followed, so a signed payment only ever reaches TensorGrid's own host.
  const within = ((url: string, init: RequestInit) => fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) })) as typeof fetch;
  let call;
  try {
    call = await x402fetch(
      API + r.backup!.model,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: input.prompt, size: SIZE_OF[String(input.aspect ?? "1:1")] ?? "square_hd", num_images: 1 }) },
      {
        signer: signer ?? (privateKeyToAccount(env.TENSORGRID_WALLET_KEY as Hex) as unknown as Signer),
        prefer: ["robinhood"],
        fetch: within,
        approve: async (req) => {
          const units = Number(req.amount);
          if (!(units <= maxUnits(r))) {
            await closeToday(env, `TensorGrid asked $${req.usd} for one ${r.name} image. Siro pays at most $${maxUnits(r) / 1e6}.`);
            throw outOfBudget(r);
          }
          if (!(await reserve(env, units))) throw outOfBudget(r);
        },
      },
    );
  } catch (e) {
    if (e instanceof Fail) throw e;
    console.error(JSON.stringify({ event: "backup_failed", resource: r.id, err: String((e as X402Error)?.code ?? e).slice(0, 200) }));
    throw failedRun();
  }
  const { res, paid } = call;
  const job: any = await res.json().catch(() => null);
  if (!res.ok) {
    console.error(JSON.stringify({ event: "backup_failed", resource: r.id, status: res.status, tx: paid?.tx ?? null, message: String(job?.message ?? "").slice(0, 300) }));
    if (paid && res.status === 402) await closeToday(env, `TensorGrid refused the payment. It said: ${String(job?.message ?? job?.error ?? "nothing").slice(0, 300)}`);
    if (res.status === 400 || res.status === 422) throw new Fail(422, "model_refused", "The model refused this request. You were not charged.");
    if (res.status === 429) throw new Fail(429, "model_busy", "The model is at capacity. Retry in a few seconds. You were not charged.");
    throw failedRun();
  }
  const url = job?.output?.images?.[0]?.url;
  if (typeof url !== "string" || !url.startsWith("https://")) {
    console.error(JSON.stringify({ event: "backup_no_image", resource: r.id, job: job?.job_id ?? null, status: job?.status ?? null }));
    throw failedRun();
  }
  console.log(JSON.stringify({ event: "backup_run", provider: "tensorgrid", resource: r.id, job: job.job_id ?? null, tx: paid?.tx ?? null }));
  meterOf(env)?.add(`tensorgrid/${r.backup!.model}`);
  return url;
}
