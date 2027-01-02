import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeEventTopics, hashMessage, hashTypedData, pad, parseAbi, recoverTypedDataAddress, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { callMessage, decodeBalanceProof, encodeBalanceProof, topupMessage } from "../shared/prepaid";

// The chain, faked: one robot (a contract account that wraps the hash the way the real ones do), its registry entry and receipts.
const chain = vi.hoisted(() => ({ receipts: {} as Record<string, any>, blockTime: 0n, codes: {} as Record<string, string>, ids: {} as Record<string, string>, frozen: false, down: false, signer: "", validSignature: null as any }));
vi.mock("../worker/onchain", async (orig) => ({
  ...(await orig<typeof import("../worker/onchain")>()),
  client: () => ({
    getTransactionReceipt: async ({ hash }: any) => {
      if (chain.down) throw new Error("HTTP request failed.");
      if (!chain.receipts[hash]) throw Object.assign(new Error("not found"), { name: "TransactionReceiptNotFoundError" });
      return chain.receipts[hash];
    },
    getBlock: async () => ({ timestamp: chain.blockTime }),
    getCode: async ({ address }: any) => chain.codes[address.toLowerCase()],
    readContract: async ({ address, functionName, args }: any) => {
      if (chain.down) throw new Error("HTTP request failed.");
      if (functionName === "machineIdOf") return chain.ids[args[0].toLowerCase()] ?? `0x${"00".repeat(32)}`;
      if (functionName === "isFrozen") return chain.frozen;
      return (await chain.validSignature(address, args[0], args[1])) ? "0x1626ba7e" : "0xffffffff";
    },
  }),
}));
const tool = vi.hoisted(() => ({ run: null as any }));
vi.mock("../worker/run", async (orig) => ({ ...(await orig<typeof import("../worker/run")>()), execute: (...a: unknown[]) => tool.run(...a) }));

const { v1 } = await import("../worker/v1");
const { refundStuck, sha256Hex } = await import("../worker/prepaid");

const TREASURY = "0x1111111111111111111111111111111111111111";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const ROBOT = "0x21269fcba3209119049f57e226cf265baa054133";
const OTHER = "0x45cb7160cab7b85454391ede1a5b04f4cae08c40";
const key = privateKeyToAccount(`0x${"11".repeat(32)}`);
const thief = privateKeyToAccount(`0x${"22".repeat(32)}`);
const events = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)", "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)"]);
const TRANSFER = encodeEventTopics({ abi: events, eventName: "Transfer" })[0];
const AUTHORIZED = encodeEventTopics({ abi: events, eventName: "AuthorizationUsed" })[0];
const wrapped = (account: string, hash: Hex) => ({ domain: { name: "RobotAccount", version: "3", chainId: 4663, verifyingContract: account as Hex }, types: { RobotMessage: [{ name: "hash", type: "bytes32" }] }, primaryType: "RobotMessage" as const, message: { hash } });
const sign = (message: string, by = key, account = ROBOT) => by.signTypedData(wrapped(account, hashMessage(message)));
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const transfer = (from: string, to: string, units: number, token = USDG) => ({ address: token, topics: [TRANSFER, pad(from as Hex), pad(to as Hex)], data: toHex(units, { size: 32 }) });
const receipt = (...logs: any[]) => ({ status: "success", blockNumber: 1n, from: "0x9999999999999999999999999999999999999999", logs });
const now = () => Math.floor(Date.now() / 1000);

function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const stmt = (sql: string, args: any[] = []): any => {
    const runNow = () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } });
    return { bind: (...a: any[]) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => runNow(), runNow };
  };
  // D1 runs a batch as one transaction.
  const batch = async (xs: any[]) => {
    db.exec("BEGIN");
    try {
      const out = xs.map((x) => x.runNow());
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return { raw: db, prepare: (sql: string) => stmt(sql), batch };
}

describe("prepaid balance", () => {
  let db: ReturnType<typeof d1>;
  let env: any;
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;
  const INPUT = JSON.stringify({ url: "https://example.com/a.jpg", question: "What am I looking at?" });
  let n = 0;

  beforeEach(() => {
    db = d1();
    env = { DB: db, TREASURY, IP_SALT: "s", PREPAID: "on" };
    Object.assign(chain, { receipts: {}, blockTime: BigInt(now()), codes: { [ROBOT]: "0x60", [OTHER]: "0x60" }, ids: { [ROBOT]: tx(1), [OTHER]: tx(2) }, frozen: false, down: false });
    chain.validSignature = async (address: string, hash: Hex, signature: Hex) => (await recoverTypedDataAddress({ ...wrapped(address, hash), signature }).catch(() => "")) === key.address;
    tool.run = vi.fn(async () => ({ text: "A box." }));
  });

  const post = async (path: string, body: string, headers: Record<string, string> = {}) => {
    const res = await v1.request(path, { method: "POST", body, headers: { "content-type": "application/json", ...headers } }, env, ctx);
    return { status: res.status, body: (await res.json()) as any };
  };
  const claim = async (hash: Hex, o: { account?: string; signature?: Hex } = {}) => {
    const account = o.account ?? ROBOT;
    return post("/prepaid", JSON.stringify({ account, tx: hash, signature: o.signature ?? (await sign(topupMessage(account, hash), key, account)) }));
  };
  const header = async (o: Partial<{ body: string; tool: string; nonce: string; expires: number; by: typeof key; account: string }> = {}) => {
    const account = o.account ?? ROBOT;
    const nonce = o.nonce ?? `nonce-${++n}-abc`;
    const expires = o.expires ?? now() + 120;
    const message = callMessage({ account, tool: o.tool ?? "vision-describe", bodySha256: await sha256Hex(o.body ?? INPUT), nonce, expires });
    return { "x-siro-balance": encodeBalanceProof({ account, nonce, expires, signature: await sign(message, o.by ?? key, account) }) };
  };
  const call = async (h?: Record<string, string>, body = INPUT, id = "vision-describe") => post(`/${id}`, body, h ?? (await header()));
  const balance = (a = ROBOT) => (db.raw.prepare("SELECT balance FROM prepaid_accounts WHERE account = ?").get(a) as any)?.balance ?? 0;
  const fund = async (units = 100_000, hash = tx(100)) => {
    chain.receipts[hash] = receipt(transfer(ROBOT, TREASURY, units));
    return claim(hash);
  };

  it("credits a top-up once and pays calls from it", async () => {
    expect(await fund()).toMatchObject({ status: 200, body: { creditedUsd: 0.1, balanceUsd: 0.1 } });
    expect(await claim(tx(100))).toMatchObject({ status: 409, body: { error: { code: "already_credited" } } });
    expect(balance()).toBe(100_000);
    const r = await call();
    expect(r).toMatchObject({ status: 200, body: { result: { text: "A box." }, receipt: { prepaid: true, amountUsd: 0.006, balanceUsd: 0.094 } } });
    expect(balance()).toBe(94_000);
    // Nothing on-chain moved for the call, so the public ledger has no row for it.
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM settlements").get()).toMatchObject({ n: 0 });
    const info = (await (await v1.request(`/prepaid/${ROBOT}`, {}, env, ctx)).json()) as any;
    expect(info).toMatchObject({ balanceUsd: 0.094, topups: [{ tx: tx(100), usd: 0.1 }], calls: [{ resource: "vision-describe", state: "done", usd: 0.006 }] });
  });

  it("credits two robots whose transfers share one bundled transaction, each its own amount", async () => {
    chain.receipts[tx(5)] = receipt(transfer(ROBOT, TREASURY, 100_000), transfer(OTHER, TREASURY, 300_000), transfer(ROBOT, OTHER, 9_000_000));
    expect((await claim(tx(5))).body.creditedUsd).toBe(0.1);
    expect((await claim(tx(5), { account: OTHER })).body.creditedUsd).toBe(0.3);
  });

  it("refuses transfers that are not this account's USDG to the treasury", async () => {
    chain.receipts[tx(1)] = receipt(transfer(OTHER, TREASURY, 100_000));
    chain.receipts[tx(2)] = receipt(transfer(ROBOT, OTHER, 100_000));
    chain.receipts[tx(3)] = receipt(transfer(ROBOT, TREASURY, 100_000, OTHER));
    chain.receipts[tx(4)] = { ...receipt(transfer(ROBOT, TREASURY, 100_000)), status: "reverted" };
    for (const i of [1, 2, 3]) expect((await claim(tx(i))).body.error.code).toBe("no_transfer");
    expect((await claim(tx(4))).body.error.code).toBe("tx_reverted");
    expect((await claim(tx(9))).body.error.code).toBe("tx_not_found");
    expect(balance()).toBe(0);
  });

  it("refuses an x402 payment as a top-up, by its event and by the ledger", async () => {
    chain.receipts[tx(6)] = receipt({ address: USDG, topics: [AUTHORIZED, pad(ROBOT as Hex), tx(77)], data: "0x" }, transfer(ROBOT, TREASURY, 100_000));
    expect((await claim(tx(6))).body.error.code).toBe("already_spent");
    chain.receipts[tx(7)] = receipt(transfer(ROBOT, TREASURY, 100_000));
    db.raw.prepare("INSERT INTO settlements (resource, network, payer, amount, tx, at) VALUES ('gas-now', 'eip155:4663', ?, 1000, ?, 1)").run(ROBOT, tx(7));
    expect((await claim(tx(7))).body.error.code).toBe("already_spent");
  });

  it("refuses an old transfer and a claim signed by someone else", async () => {
    chain.receipts[tx(8)] = receipt(transfer(ROBOT, TREASURY, 100_000));
    expect((await claim(tx(8), { signature: await sign(topupMessage(ROBOT, tx(8)), thief) })).body.error.code).toBe("bad_signature");
    chain.blockTime = BigInt(now() - 8 * 86400);
    expect((await claim(tx(8))).body.error.code).toBe("too_old");
    expect(balance()).toBe(0);
  });

  it("does not take the owner key's plain signature for a contract account", async () => {
    await fund();
    const expires = now() + 60;
    const message = callMessage({ account: ROBOT, tool: "vision-describe", bodySha256: await sha256Hex(INPUT), nonce: "plain-sig-1", expires });
    const h = { "x-siro-balance": encodeBalanceProof({ account: ROBOT, nonce: "plain-sig-1", expires, signature: await key.signMessage({ message }) }) };
    expect((await call(h)).body.error.code).toBe("bad_signature");
  });

  it("uses a signed call once, and only for the body and tool it names", async () => {
    await fund();
    const h = await header();
    expect((await call(h)).status).toBe(200);
    expect(await call(h)).toMatchObject({ status: 409, body: { error: { code: "nonce_used" } } });
    expect((await call(await header(), JSON.stringify({ url: "https://example.com/other.jpg" }))).body.error.code).toBe("bad_signature");
    expect((await call(await header({ tool: "translate" }))).body.error.code).toBe("bad_signature");
    expect((await call(await header({ by: thief }))).body.error.code).toBe("bad_signature");
    expect((await call(await header({ expires: now() - 1 }))).body.error.code).toBe("expired");
    expect((await call(await header({ expires: now() + 3600 }))).body.error.code).toBe("expires_too_far");
    expect(tool.run).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(94_000);
  });

  it("never spends below zero, also when calls arrive together", async () => {
    await fund(13_000);
    const hs = await Promise.all([1, 2, 3, 4, 5].map(() => header()));
    const rs = await Promise.all(hs.map((h) => call(h)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(2);
    expect(rs.filter((r) => r.body.error?.code === "balance_low")).toHaveLength(3);
    expect(balance()).toBe(1_000);
    expect(tool.run).toHaveBeenCalledTimes(2);
  });

  it("runs one of two identical calls sent at the same moment", async () => {
    await fund();
    const h = await header();
    const rs = await Promise.all([call(h), call(h)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(balance()).toBe(94_000);
  });

  it("puts the price back when the tool fails, and charges nothing for bad input", async () => {
    await fund();
    tool.run = vi.fn(async () => {
      throw new Error("boom");
    });
    expect(await call()).toMatchObject({ status: 502, body: { refunded: { usd: 0.006 } } });
    expect(balance()).toBe(100_000);
    const bad = JSON.stringify({ question: "no link" });
    expect((await call(await header({ body: bad }), bad)).status).toBe(400);
    expect(balance()).toBe(100_000);
  });

  it("blocks a frozen or unregistered robot and keeps its balance", async () => {
    await fund();
    chain.frozen = true;
    expect(await call()).toMatchObject({ status: 403, body: { error: { code: "machine_frozen" } } });
    chain.frozen = false;
    chain.ids = {};
    expect((await call()).body.error.code).toBe("not_registered");
    expect(balance()).toBe(100_000);
    expect(tool.run).not.toHaveBeenCalled();
  });

  it("takes nothing when the chain cannot be read", async () => {
    await fund();
    chain.down = true;
    expect(await call()).toMatchObject({ status: 503, body: { error: { code: "chain_unavailable" } } });
    expect(balance()).toBe(100_000);
  });

  it("refunds a call whose worker died, once", async () => {
    await fund();
    db.raw.prepare("UPDATE prepaid_accounts SET balance = 94000").run();
    db.raw.prepare("INSERT INTO prepaid_calls (account, nonce, resource, amount, at) VALUES (?, 'stuck-1', 'vision-describe', 6000, ?)").run(ROBOT, now() - 1000);
    await refundStuck(env);
    await refundStuck(env);
    expect(balance()).toBe(100_000);
  });

  it("covers the listed tools only, and lets only testers in while testing", async () => {
    await fund();
    const body = JSON.stringify({ text: "hello", target: "es" });
    expect((await call(await header({ tool: "translate", body }), body, "translate")).body.error.code).toBe("not_prepaid");
    env.PREPAID = "team";
    expect((await call()).body.error.code).toBe("testing");
    env.PREPAID_TESTERS = `0x${"ab".repeat(20)}, ${ROBOT.toUpperCase().replace("0X", "0x")}`;
    expect((await call()).status).toBe(200);
    env.PREPAID = undefined;
    expect((await call()).body.error.code).toBe("not_open");
  });

  it("refuses a malformed header", () => {
    expect(decodeBalanceProof("nope")).toBeNull();
    expect(decodeBalanceProof(btoa(JSON.stringify({ account: ROBOT, nonce: "short", expires: 1, signature: `0x${"11".repeat(65)}` })))).toBeNull();
    expect(hashTypedData(wrapped(ROBOT, tx(1)))).toMatch(/^0x/);
  });
});
