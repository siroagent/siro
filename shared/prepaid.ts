// Prepaid balance for robot accounts: the texts they sign and the header they send. The rules are in worker/prepaid.ts.
import type { Hex } from "viem";

/** Tools a balance can pay for. */
export const PREPAID_TOOLS = ["vision-describe"];
/** How far ahead a signed call may expire. */
export const MAX_EXPIRY_SECONDS = 600;
/** A transfer older than this is not credited. */
export const TOPUP_MAX_AGE_SECONDS = 7 * 86400;

/** Signed once per top-up, so nobody else can claim the transfer. */
export const topupMessage = (account: string, tx: string) => `Siro: add this transfer to my balance\naccount: ${account.toLowerCase()}\ntx: ${tx.toLowerCase()}`;

/** Signed once per call. It names the tool and the exact request body, so the signature is worth nothing for another call. */
export const callMessage = (p: { account: string; tool: string; bodySha256: string; nonce: string; expires: number }) =>
  `Siro: pay for this call from my balance\naccount: ${p.account.toLowerCase()}\ntool: ${p.tool}\nbody sha256: ${p.bodySha256}\nnonce: ${p.nonce}\nexpires: ${p.expires}`;

/** The x-siro-balance header: base64 JSON { account, nonce, expires, signature }. expires is in unix seconds. */
export type BalanceProof = { account: string; nonce: string; expires: number; signature: Hex };
export const encodeBalanceProof = (p: BalanceProof) => btoa(JSON.stringify(p));

export const isSignature = (v: unknown): v is Hex => typeof v === "string" && /^0x(?:[0-9a-fA-F]{2}){65,2000}$/.test(v);
export const isAccount = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

export function decodeBalanceProof(raw: string): BalanceProof | null {
  try {
    const p = JSON.parse(atob(raw.trim()));
    if (!isAccount(p?.account) || !isSignature(p.signature)) return null;
    if (typeof p.nonce !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(p.nonce)) return null;
    if (!Number.isSafeInteger(p.expires)) return null;
    return { account: p.account.toLowerCase(), nonce: p.nonce, expires: p.expires, signature: p.signature };
  } catch {
    return null;
  }
}
