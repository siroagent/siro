import { describe, expect, it } from "vitest";
import { notChargedProof, requirements, CHAINS, type PaymentPayload } from "../worker/x402";
import { newer, updateLine } from "../cli/src/update";
import { failed, failureRow } from "../worker/failures";

const env = { TREASURY: "0x1111111111111111111111111111111111111111", SOLANA_TREASURY: "" } as unknown as Env;
const robinhood = CHAINS.find((c) => c.network === "eip155:4663")!;
const NONCE = `0x${"ab".repeat(32)}`;
const FROM = "0x2222222222222222222222222222222222222222";
const USDC_BASE = CHAINS.find((c) => c.network === "eip155:8453")!.asset;

describe("notCharged proof", () => {
  it("names the token, payer, nonce and expiry to check on an EVM chain", () => {
    const req = requirements(env, 1000n, robinhood);
    const p: PaymentPayload = { x402Version: 2, payload: { signature: "0x", authorization: { from: FROM, to: env.TREASURY, value: "1000", validAfter: "0", validBefore: "1796400000", nonce: NONCE } } };
    const proof = notChargedProof(p, req);
    expect(proof).toMatchObject({ network: "eip155:4663", token: robinhood.asset, from: FROM, nonce: NONCE, validBefore: 1796400000 });
    expect(proof.check).toContain(`authorizationState(${FROM}, ${NONCE})`);
    expect(proof.check).toContain("returns false");
  });

  it("says the Solana transaction was never broadcast", () => {
    const sol = CHAINS.find((c) => c.vm === "svm")!;
    const proof = notChargedProof({ x402Version: 2, payload: { transaction: "AAAA" } }, { ...requirements(env, 1000n, robinhood), network: sol.network, asset: sol.asset });
    expect(proof.check).toMatch(/never broadcast/);
    expect(proof).not.toHaveProperty("nonce");
  });
});

describe("CLI update notice", () => {
  it("compares versions numerically", () => {
    expect(newer("0.1.10", "0.1.9")).toBe(true);
    expect(newer("0.1.7", "0.1.7")).toBe(false);
    expect(newer("0.1.6", "0.1.7")).toBe(false);
    expect(newer("1.0.0", "0.9.9")).toBe(true);
  });

  it("prints one update line only when this version is older", () => {
    expect(updateLine("0.1.8", "0.1.7", "https://siroagent.com")).toBe("siro 0.1.8 is out (this is 0.1.7). Update: npm i -g https://siroagent.com/cli/siro.tgz");
    expect(updateLine("0.1.7", "0.1.7", "https://siroagent.com")).toBeNull();
    expect(updateLine(null, "0.1.7", "https://siroagent.com")).toBeNull();
  });
});

describe("public failures log", () => {
  const fakeDb = () => {
    const calls: unknown[][] = [];
    const db = { prepare: () => ({ bind: (...a: unknown[]) => (calls.push(a), { run: async () => ({}) }) }) };
    return { calls, env: { ...env, DB: db } as unknown as Env };
  };

  it("logs a failure with what is needed to check it, and returns the proof", async () => {
    const { calls, env: e } = fakeDb();
    const req = requirements(env, 2000n, robinhood);
    const p: PaymentPayload = { x402Version: 2, payload: { signature: "0x", authorization: { from: FROM, to: env.TREASURY, value: "2000", validAfter: "0", validBefore: "1796400000", nonce: NONCE } } };
    const proof = await failed(e, { resource: "gas-now", kind: "crash", code: "resource_failed", payment: p, req, payer: FROM.toUpperCase().replace("0X", "0x") });
    expect(proof).toMatchObject({ nonce: NONCE, from: FROM });
    expect(calls[0]).toEqual(["gas-now", "crash", "resource_failed", "eip155:4663", robinhood.asset, FROM, 2000, NONCE, 1796400000, expect.any(Number)]);
  });

  it("shows each row as not charged with its on-chain check", () => {
    const row = failureRow({ id: 1, resource: "gas-now", kind: "test", code: "test_failure", network: "eip155:8453", token: USDC_BASE, payer: FROM, amount: 1000, nonce: NONCE, validBefore: 1796400000, at: 1796380000 });
    expect(row).toMatchObject({ charged: false, usd: 0.001, kind: "test" });
    expect(row.check).toBe(`authorizationState(${FROM}, ${NONCE}) on ${USDC_BASE} (eip155:8453) returns false`);
  });
});
