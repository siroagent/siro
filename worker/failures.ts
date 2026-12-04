// Paid calls that failed after the payment was signed and verified. Each one is logged with what a payer needs to
// check on-chain that it was not charged, and listed publicly at /api/failures, so "a failed call is never charged"
// rests on real failures anyone can check, not only on fail tests. No input or output is stored; the payer address
// is already public on the ledger for every paid call.
import { notChargedProof, normPayer, type PaymentPayload, type Requirements } from "./x402";

export type FailureKind = "error" | "crash" | "settle" | "test";

/** Logs the failure and returns the notCharged proof for the response. Never throws. */
export async function failed(env: Env, o: { resource: string; kind: FailureKind; code: string; payment: PaymentPayload; req: Requirements; payer: string }) {
  const proof = notChargedProof(o.payment, o.req);
  await env.DB.prepare("INSERT INTO failures (resource, kind, code, network, token, payer, amount, nonce, valid_before, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)")
    .bind(o.resource, o.kind, o.code, o.req.network, o.req.asset, normPayer(o.payer), Number(o.req.amount), "nonce" in proof ? proof.nonce : null, "validBefore" in proof ? proof.validBefore : null, Math.floor(Date.now() / 1000))
    .run()
    .catch((e) => console.error(JSON.stringify({ event: "failure_log_failed", err: String(e) })));
  return proof;
}

export const FAILURES_MAX = 200;

type Row = { id: number; resource: string; kind: FailureKind; code: string; network: string; token: string; payer: string; amount: number; nonce: string | null; validBefore: number | null; at: number };

/** One public row: the failure and the exact on-chain check that shows nothing moved. */
export function failureRow(r: Row) {
  return {
    id: r.id,
    at: r.at,
    resource: r.resource,
    kind: r.kind,
    code: r.code,
    network: r.network,
    token: r.token,
    payer: r.payer,
    usd: r.amount / 1e6,
    nonce: r.nonce,
    validBefore: r.validBefore,
    charged: false,
    check: r.nonce
      ? `authorizationState(${r.payer}, ${r.nonce}) on ${r.token} (${r.network}) returns false`
      : "Solana: the signed transaction was never broadcast, and it expired with its blockhash about a minute after signing",
  };
}

export async function listFailures(env: Env, before: number, limit: number) {
  const rows = await env.DB.prepare(
    "SELECT id, resource, kind, code, network, token, payer, amount, nonce, valid_before AS validBefore, at FROM failures WHERE at < ?1 ORDER BY at DESC, id DESC LIMIT ?2",
  )
    .bind(before, limit)
    .all<Row>();
  const totals = await env.DB.prepare("SELECT kind, COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM failures GROUP BY kind").all<{ kind: FailureKind; n: number; amount: number }>();
  return {
    totals: Object.fromEntries(totals.results.map((t) => [t.kind, { calls: t.n, usdNotCharged: t.amount / 1e6 }])),
    rows: rows.results.map(failureRow),
  };
}
