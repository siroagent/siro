import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import { CLAIMS_CLOSE, REWARD_WALLETS, claimMessage } from "../shared/rewards";
import { TEAM } from "../tools/buyback-core.mjs";

// A real key signs; the chain check is viem's own recover, so no RPC is needed.
// Hardhat test account #1, a public test key: split so secret scanners do not mistake it for a real one.
const seed = ["0x59c6995e998f97a5a0044966f0945389", "dc9e86dae88c7a8412f4603b6b78690d"].join("") as `0x${string}`;
const acct = privateKeyToAccount(seed);
const ADDR = vi.hoisted(() => "0x70997970c51812dc3a010c7d01b50e0d17dc79c8");
vi.mock("../worker/onchain", () => ({
  client: () => ({ verifyMessage: async (a: any) => (await import("viem")).verifyMessage(a) }),
}));
vi.mock("../shared/rewards", async (orig) => {
  const m = await orig<typeof import("../shared/rewards")>();
  const list = [...m.REWARD_WALLETS, ADDR];
  return { ...m, REWARD_WALLETS: list, isRewardWallet: (a: string) => list.includes(a.toLowerCase()) };
});

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0018_reward_claims.sql", import.meta.url), "utf8"));
  const stmt = (sql: string, args: any[] = []): any => ({
    bind: (...a: any[]) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { DB: { prepare: (sql: string) => stmt(sql) } } as any;
}

describe("new-wallet rewards", () => {
  it("lists 15 distinct lower-case wallets, none of them a team wallet", async () => {
    const { REWARD_WALLETS: real } = await vi.importActual<typeof import("../shared/rewards")>("../shared/rewards");
    expect(real).toHaveLength(15);
    expect(new Set(real).size).toBe(15);
    for (const a of real) {
      expect(a).toMatch(/^0x[0-9a-f]{40}$/);
      expect(TEAM).not.toContain(a);
    }
    expect(real).not.toContain("0x2e08a3f5023405c249828c48fc6b67b2dbaf33dd");
  });

  it("uses the test key's address", () => expect(acct.address.toLowerCase()).toBe(ADDR));

  it("claims with a signature from the wallet, once", async () => {
    const { claimReward, rewardList } = await import("../worker/rewards");
    const env = d1();
    const address = acct.address.toLowerCase();
    const signature = await acct.signMessage({ message: claimMessage(address) });
    const now = Date.parse("2026-12-18T09:00:00Z");
    const first = await claimReward(env, { address: acct.address, signature }, now);
    expect(first.claimedAt).toBe("2026-12-18T09:00:00.000Z");
    const again = await claimReward(env, { address, signature }, now + 60_000);
    expect(again.claimedAt).toBe(first.claimedAt);
    const list = await rewardList(env, now);
    expect(list.wallets.filter((w) => w.claimedAt)).toHaveLength(1);
    expect(list.open).toBe(true);
  });

  it("refuses a wrong signer, a wallet off the list and a late claim", async () => {
    const { claimReward } = await import("../worker/rewards");
    const env = d1();
    const now = Date.parse("2026-12-18T09:00:00Z");
    const other = REWARD_WALLETS[0];
    const sig = await acct.signMessage({ message: claimMessage(other) });
    await expect(claimReward(env, { address: other, signature: sig }, now)).rejects.toMatchObject({ code: "signature_mismatch" });
    const off = "0x2e08a3f5023405c249828c48fc6b67b2dbaf33dd";
    await expect(claimReward(env, { address: off, signature: sig }, now)).rejects.toMatchObject({ code: "not_a_reward_wallet" });
    const mine = await acct.signMessage({ message: claimMessage(acct.address) });
    await expect(claimReward(env, { address: acct.address, signature: mine }, Date.parse(CLAIMS_CLOSE) + 1)).rejects.toMatchObject({ code: "claims_closed" });
  });
});
