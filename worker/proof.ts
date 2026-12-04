// Result receipts. Every settled call records sha256(JSON.stringify(result)), its byte size and its kind,
// and the same hash goes back to the payer in the receipt. Calls paid by the Siro team's own wallets also
// keep the full result, so /activity can show what a paid call returns without exposing anyone else's.
import type { Hex } from "viem";
import type { NetworkKey } from "../shared/catalog";
import { client } from "./onchain";

/** Wallets the Siro team pays from. Their calls are tests and demos, so their results are public. */
export const PROOF_PAYERS = new Set(["0x77875ca3e5077493d8b2d4f273d7d4a740da70ad", "0xa6f3f0702ccc817436983e78250df00b28d4ba17"]);
const MAX_PROOF_BYTES = 65_536;

export type ResultReceipt = { sha: string; bytes: number; kind: "text" | "image" | "video" | "audio" | "data"; json: string; mediaKey: string | null };

/** The R2 key of a file Siro stored for this result (an https://…/media/<key> link), or null. */
export function mediaKeyOf(result: unknown): string | null {
  const o = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  for (const k of ["image", "video", "audio"]) {
    const m = typeof o[k] === "string" ? /^https:\/\/[^/]+\/media\/([\w./-]{1,200})$/.exec(o[k] as string) : null;
    if (m && !m[1].includes("..")) return m[1];
  }
  return null;
}

export async function resultReceipt(result: unknown): Promise<ResultReceipt> {
  const json = JSON.stringify(result) ?? "null";
  const raw = new TextEncoder().encode(json);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const o = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const kind = typeof o.image === "string" ? "image" : typeof o.video === "string" ? "video" : typeof o.audio === "string" ? "audio" : typeof o.text === "string" ? "text" : "data";
  return { sha, bytes: raw.byteLength, kind, json, mediaKey: mediaKeyOf(result) };
}

/** The settlement insert with the receipt columns, plus the full result when a team wallet paid. */
/** cost: what the call cost Siro upstream in 6-decimal units (shared/costs.ts rates), null when unknown. */
export function settlementStatements(db: D1Database, s: { resource: string; network: string; payer: string; amount: number; tx: string; ms: number; pending?: boolean; cost: number | null }, rr: ResultReceipt) {
  const out = [
    db
      .prepare("INSERT INTO settlements (resource, network, payer, amount, tx, ms, at, result_sha, result_bytes, result_kind, media_key, pending, cost) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)")
      .bind(s.resource, s.network, s.payer, s.amount, s.tx, s.ms, Math.floor(Date.now() / 1000), rr.sha, rr.bytes, rr.kind, rr.mediaKey, s.pending ? 1 : 0, s.cost),
  ];
  if (PROOF_PAYERS.has(s.payer.toLowerCase())) {
    const cut = rr.json.length > MAX_PROOF_BYTES;
    out.push(db.prepare("INSERT INTO proofs (tx, result, cut) VALUES (?1, ?2, ?3) ON CONFLICT (tx) DO NOTHING").bind(s.tx, cut ? rr.json.slice(0, MAX_PROOF_BYTES) : rr.json, cut ? 1 : 0));
  }
  return out;
}

const RECEIPT_NETS: Record<string, NetworkKey> = { "eip155:4663": "robinhood", "eip155:8453": "base" };

/** Looks up a few pending settlements on-chain: a mined transfer becomes confirmed, a reverted one stays out of totals. */
export async function confirmPending(env: Env, max = 10) {
  try {
    const rows = await env.DB.prepare("SELECT id, network, tx FROM settlements WHERE pending = 1 ORDER BY at LIMIT ?1").bind(max).all<{ id: number; network: string; tx: string }>();
    for (const r of rows.results) {
      const net = RECEIPT_NETS[r.network];
      if (!net) continue;
      const receipt = await client(env, net).getTransactionReceipt({ hash: r.tx as Hex }).catch(() => null);
      if (!receipt) continue;
      await env.DB.prepare("UPDATE settlements SET pending = ?1 WHERE id = ?2").bind(receipt.status === "success" ? 0 : 2, r.id).run();
    }
  } catch (e) {
    console.error(JSON.stringify({ event: "confirm_pending_failed", err: String(e).slice(0, 200) }));
  }
}

/**
 * The same totals without the Siro team's own wallets (PROOF_PAYERS). `returning` = wallets that paid on 2+ UTC days.
 * The largest wallet is also taken out, so no single payer can carry the picture unseen.
 */
export function outsideTeam(rows: { payer: string; calls: number; amount: number; days: number }[]) {
  const out = rows.filter((r) => !PROOF_PAYERS.has(r.payer.toLowerCase()));
  const sum = (xs: typeof out) => ({ payers: xs.length, paidCalls: xs.reduce((a, r) => a + r.calls, 0), volumeUsd: xs.reduce((a, r) => a + r.amount, 0) / 1e6 });
  const all = sum(out);
  const top = out.reduce<(typeof out)[number] | null>((a, r) => (!a || r.amount > a.amount ? r : a), null);
  return {
    ...all,
    returning: out.filter((r) => r.days > 1).length,
    largestShare: top && all.volumeUsd ? top.amount / 1e6 / all.volumeUsd : 0,
    withoutLargest: sum(out.filter((r) => r !== top)),
  };
}
