// /llms.txt: the first file a cold agent reads. Generated from the same catalog that prices the 402 quotes, so the
// ids and prices here are the ones that get charged.
import { CATEGORIES, RESOURCES, ROUTER, formatPrice, type Resource } from "../shared/catalog";
import { premiumReady } from "./premium";

const line = (r: Resource, from = false) => `- ${r.id} (${from ? "from " : ""}${formatPrice(r.price)}): ${r.name}. ${r.summary}`;

export function llmsTxt(env: Env, origin: string): string {
  const live = RESOURCES.filter((r) => premiumReady(env, r));
  const groups = new Map<string, Resource[]>();
  for (const r of live) groups.set(CATEGORIES[r.category], [...(groups.get(CATEGORIES[r.category]) ?? []), r]);
  return [
    "# Siro",
    "",
    `> One wallet for an AI agent to pay for tools, one call at a time, over x402. ${live.length} tools, each with a fixed USD price quoted before anything is signed. USDG on Robinhood Chain, or USDC on Base, Solana, Arbitrum and Polygon. No account, no API key.`,
    "",
    "## How a call works",
    "",
    `1. POST ${origin}/v1/<id> with a JSON body. Without a payment the answer is 402 with the price and the networks it can be paid on.`,
    "2. Sign one of those payments (x402 v2, exact scheme) and send the same POST with the PAYMENT-SIGNATURE header.",
    "3. Siro verifies the signature, runs the tool, and settles only after the tool returned a result. The response carries the result and a receipt with the transaction hash and the sha256 of the result.",
    "",
    "## If something fails",
    "",
    "- Bad input is refused before any payment: no quote, no charge.",
    "- If the tool fails after you signed, the payment is not settled. Nothing moves on-chain, the signed authorization is released, and the error says \"You were not charged.\" Sign a new payment to try again; there is nothing to refund.",
    "- That error also carries notCharged, so you can check it yourself: on EVM, authorizationState(from, nonce) on the token stays false (the signed transfer was never used), and after validBefore it can never be used. On Solana the signed transaction was never broadcast.",
    `- To test this path on purpose, send a signed call with the header x-siro-fail-test: 1. Siro verifies the payment, then fails without running the tool (502 test_failure). CLI: siro call gas-now --fail-test, which reads authorizationState from the chain for you. MCP: siro_call with failTest: true.`,
    `- Every paid call that failed after signing, real or test, is public at ${origin}/api/failures with its nonce and the check, so you can verify none was charged.`,
    "- A broadcast that is not confirmed yet comes back with the result and a receipt marked pending.",
    "",
    "## Ways in",
    "",
    `- HTTP: ${origin}/v1/<id>. Catalog with input schemas: ${origin}/v1/resources. OpenAPI: ${origin}/openapi.json`,
    `- Remote MCP: ${origin}/mcp (tools siro_resources, siro_resource_schema, siro_call, siro_discover, siro_tokens)`,
    `- CLI and local MCP with a capped wallet: npm i -g ${origin}/cli/siro.tgz, then siro init, siro call <id>, siro mcp. Default caps: $0.10 a payment, $1 a day; the owner changes them with siro limits.`,
    "- Bring your own x402 v2 wallet. Tested: TOLLA Pass (open source, MIT, github.com/tolla-network/pass), CLI and MCP, pays USDG on Robinhood Chain inside caps the agent cannot raise. From 0.1.3 it reads authorizationState on-chain after a signature expires and gives back the cap room of a failed call that never settled. Setup: tolla-pass allow add siroagent.com",
    `- Skill for agents: ${origin}/skill.md. Docs: ${origin}/docs. Public ledger of every paid call: ${origin}/api/ledger. Failed paid calls, none charged: ${origin}/api/failures`,
    "",
    "## Router",
    "",
    line(ROUTER, true),
    "",
    ...[...groups].flatMap(([label, rs]) => [`## ${label}`, "", ...rs.map((r) => line(r)), ""]),
  ].join("\n");
}
