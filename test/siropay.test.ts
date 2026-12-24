import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { privateKeyToAccount } from "viem/accounts";
import { pad, toHex, verifyMessage, type Hex } from "viem";
import {
  BURN_ADDRESS,
  LATE_SECONDS,
  MAX_DRIFT,
  MIN_DEPTH_USD,
  MIN_SAMPLES,
  SIRO_TOKEN,
  TAG,
  burnMessage,
  checkQuote,
  decodeProof,
  encodeProof,
  guardPrice,
  quoteAmount,
  tagOf,
  weekStart,
  type BurnQuote,
} from "../shared/siropay";

// ---- A D1 stand-in on node:sqlite, with every migration applied ----

function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async <T>() => (db.prepare(sql).get(...(args as any[])) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(args as any[])) as T[] }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as any[])).changes) } }),
  });
  return { raw: db, prepare: (sql: string) => stmt(sql), batch: async (xs: { run: () => Promise<unknown> }[]) => Promise.all(xs.map((x) => x.run())) };
}

// ---- The chain, faked: one burn receipt and a fixed price ----

const chain = vi.hoisted(() => ({ receipt: null as any, blockTime: 0n, price: { siroUsd: 0.00002, ethUsd: 1500, depthUsd: 10_000 } }));
vi.mock("../worker/onchain", () => ({
  client: () => ({
    getTransactionReceipt: async () => chain.receipt,
    getBlock: async () => ({ timestamp: chain.blockTime }),
    verifyMessage: (a: any) => verifyMessage(a),
  }),
}));
vi.mock("../shared/siropay", async (orig) => ({ ...(await orig<typeof import("../shared/siropay")>()), readSiroPrice: async () => chain.price }));

const { checkBurn, makeQuote, openFor, samplePrice, settleBurn, budget } = await import("../worker/siropay");
const { byId } = await import("../shared/catalog");

const TEAM_KEY = "0x" + "11".repeat(32);
const team = privateKeyToAccount(TEAM_KEY as Hex);
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

describe("amounts and tags", () => {
  it("rounds up to whole tags and keeps the quote number in the last 9 digits", () => {
    const wei = quoteAmount(1000n, 0.00002, 123n);
    expect(tagOf(wei)).toBe(123n);
    // $0.001 at $0.00002 is 50 SIRO; never less than that.
    expect(wei).toBeGreaterThanOrEqual(50n * 10n ** 18n);
    expect(wei - 50n * 10n ** 18n).toBeLessThan(TAG * 2n);
    expect(() => quoteAmount(1000n, 0.00002, TAG)).toThrow();
  });

  it("pays more tokens, never fewer, when the price is lower", () => {
    expect(quoteAmount(1000n, 0.00001, 0n)).toBeGreaterThan(quoteAmount(1000n, 0.00002, 0n));
  });
});

describe("price guard", () => {
  const now = { siroUsd: 1, ethUsd: 1500, depthUsd: MIN_DEPTH_USD + 1 };
  it("uses the lower of now and the window average", () => {
    expect(guardPrice(now, Array(MIN_SAMPLES).fill(1.1))).toEqual({ ok: true, priceUsd: 1 });
    expect(guardPrice({ ...now, siroUsd: 1.1 }, Array(MIN_SAMPLES).fill(1))).toEqual({ ok: true, priceUsd: 1 });
  });
  it("pauses on a thin pool, few samples, or a jump", () => {
    expect(guardPrice({ ...now, depthUsd: MIN_DEPTH_USD - 1 }, Array(MIN_SAMPLES).fill(1))).toEqual({ ok: false, reason: "thin_pool" });
    expect(guardPrice(now, Array(MIN_SAMPLES - 1).fill(1))).toEqual({ ok: false, reason: "no_samples" });
    expect(guardPrice({ ...now, siroUsd: 1 + MAX_DRIFT + 0.01 }, Array(MIN_SAMPLES).fill(1))).toEqual({ ok: false, reason: "drift" });
  });
});

describe("client check of a quote", () => {
  const q: BurnQuote = { scheme: "siro-burn", network: "eip155:4663", quote: "abc12345", token: SIRO_TOKEN, to: BURN_ADDRESS, amount: quoteAmount(1000n, 0.00002, 5n).toString(), usd: 0.001, priceUsd: 0.00002, expires: 0, retryUntilSeconds: 0, message: "" };
  it("accepts a fair quote", () => expect(checkQuote(q, 0.001, 0.00002)).toBeNull());
  it("refuses another token, another address, another price or too many tokens", () => {
    expect(checkQuote({ ...q, token: BURN_ADDRESS }, 0.001, 0.00002)).toMatch(/another token/);
    expect(checkQuote({ ...q, to: SIRO_TOKEN }, 0.001, 0.00002)).toMatch(/dead address/);
    expect(checkQuote(q, 0.002, 0.00002)).toMatch(/not the tool/);
    expect(checkQuote(q, 0.001, 0.00004)).toMatch(/more \$SIRO/);
  });
});

describe("proof header and week", () => {
  it("round-trips and refuses junk", () => {
    const p = { quote: "abcdef1234", tx: `0x${"ab".repeat(32)}` as Hex, signature: `0x${"cd".repeat(65)}` as Hex };
    expect(decodeProof(encodeProof(p))).toEqual(p);
    expect(decodeProof("nope")).toBeNull();
    expect(decodeProof(btoa(JSON.stringify({ ...p, tx: "0x12" })))).toBeNull();
  });
  it("starts the week on Monday 00:00 UTC", () => {
    expect(new Date(weekStart(Date.UTC(2026, 11, 24, 15) / 1000) * 1000).toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(new Date(weekStart(Date.UTC(2026, 11, 21, 0) / 1000) * 1000).toISOString()).toBe("2026-12-21T00:00:00.000Z");
  });
});

describe("quotes and burns", () => {
  let db: ReturnType<typeof d1>;
  let env: Env;
  const gas = byId("gas-now")!;
  const seed = (n: number) => {
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < n; i++) db.raw.prepare("INSERT INTO siro_price (at, siro_usd, eth_usd, depth_usd) VALUES (?, ?, ?, ?)").run(now - 60 * (i + 1), 0.00002, 1500, 10_000);
  };
  const burnReceipt = (from: string, wei: string, extra: Partial<{ status: string; token: string; to: string }> = {}) => ({
    status: extra.status ?? "success",
    blockNumber: 1n,
    logs: [{ address: extra.token ?? SIRO_TOKEN, topics: [TRANSFER, pad(from as Hex), pad((extra.to ?? BURN_ADDRESS) as Hex)], data: toHex(BigInt(wei), { size: 32 }) }],
  });
  const proofFor = async (quote: string, tx: Hex) => ({ quote, tx, signature: await team.signMessage({ message: burnMessage(quote, tx) }) });

  beforeEach(() => {
    db = d1();
    // "on": the test key is not one of the team wallets that "team" mode lets in.
    env = { DB: db, SIRO_PAY: "on", SIRO_PAY_WEEKLY_USD: "5" } as unknown as Env;
    chain.blockTime = BigInt(Math.floor(Date.now() / 1000));
    chain.receipt = null;
  });

  it("is closed when off, to wallets outside the team in testing, and without a payer", async () => {
    const testing = { ...env, SIRO_PAY: "team" } as Env;
    expect((await openFor({ ...env, SIRO_PAY: "off" } as Env, team.address, 0.001))?.off).toBe("off");
    expect((await openFor(env, null, 0.001))?.off).toBe("no_payer");
    expect((await openFor(testing, "0x2222222222222222222222222222222222222222", 0.001))?.off).toBe("testing");
    // A team wallet (the Cubs test wallet, excluded from outside stats) is let in while testing.
    expect(await openFor(testing, "0x7ba127c9d45a81a431920f2d015b4dca5707a1d5", 0.001)).toBeNull();
    expect(await openFor(env, "0x2222222222222222222222222222222222222222", 0.001)).toBeNull();
  });

  it("gives no quote before the price log has enough samples", async () => {
    seed(MIN_SAMPLES - 1);
    expect(await makeQuote(env, gas, 1000n, team.address)).toMatchObject({ off: "no_samples" });
  });

  it("runs the whole path: quote, burn, check, settle, and refuses a second use", async () => {
    seed(MIN_SAMPLES);
    const q = (await makeQuote(env, gas, 1000n, team.address)) as BurnQuote;
    expect(q.quote).toBeTruthy();
    expect(checkQuote(q, 0.001, 0.00002)).toBeNull();
    const tx = `0x${"aa".repeat(32)}` as Hex;
    chain.receipt = burnReceipt(team.address, q.amount);
    const ok = await checkBurn(env, gas, await proofFor(q.quote, tx));
    expect(ok).toMatchObject({ ok: true, payer: team.address });
    // While it runs, the same proof cannot start a second call.
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ ok: false, code: "burn_busy" });
    // A failed call gives the burn back for a retry; a good one uses it for good.
    await settleBurn(env, q.quote, false);
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ ok: true });
    await settleBurn(env, q.quote, true);
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ ok: false, code: "burn_used" });
  });

  it("refuses a burn of the wrong amount, to the wrong address, from another wallet, signed by someone else, or late", async () => {
    seed(MIN_SAMPLES);
    const q = (await makeQuote(env, gas, 1000n, team.address)) as BurnQuote;
    const tx = `0x${"bb".repeat(32)}` as Hex;
    chain.receipt = burnReceipt(team.address, (BigInt(q.amount) - 1n).toString());
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ code: "burn_mismatch" });
    chain.receipt = burnReceipt(team.address, q.amount, { to: "0x3333333333333333333333333333333333333333" });
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ code: "burn_mismatch" });
    chain.receipt = burnReceipt(team.address, q.amount, { token: "0x3333333333333333333333333333333333333333" });
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ code: "burn_mismatch" });
    chain.receipt = burnReceipt("0x4444444444444444444444444444444444444444", q.amount);
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ code: "not_payer" });
    chain.receipt = burnReceipt(team.address, q.amount, { status: "reverted" });
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ code: "burn_reverted" });
    chain.receipt = burnReceipt(team.address, q.amount);
    const other = privateKeyToAccount(`0x${"22".repeat(32)}`);
    expect(await checkBurn(env, gas, { quote: q.quote, tx, signature: await other.signMessage({ message: burnMessage(q.quote, tx) }) })).toMatchObject({ code: "bad_signature" });
    chain.blockTime = BigInt(q.expires + LATE_SECONDS + 1);
    expect(await checkBurn(env, gas, await proofFor(q.quote, tx))).toMatchObject({ code: "burn_late" });
  });

  it("still takes a burn mined a little after the quote ended, since the tokens are gone either way", async () => {
    seed(MIN_SAMPLES);
    const q = (await makeQuote(env, gas, 1000n, team.address)) as BurnQuote;
    chain.receipt = burnReceipt(team.address, q.amount);
    chain.blockTime = BigInt(q.expires + LATE_SECONDS);
    expect(await checkBurn(env, gas, await proofFor(q.quote, `0x${"ab".repeat(32)}`))).toMatchObject({ ok: true });
  });

  it("keeps an unclaimed quote for the whole retry window", async () => {
    const at = Math.floor(Date.now() / 1000);
    const add = (id: string, wei: string, expires: number) => db.raw.prepare("INSERT INTO burn_quotes (id, resource, payer, usd, siro_wei, price, created, expires) VALUES (?, 'gas-now', ?, 1000, ?, 0.00002, ?, ?)").run(id, team.address.toLowerCase(), wei, expires - 120, expires);
    add("two-hours", "1", at - 7200);
    add("two-days", "2", at - 172_800);
    await samplePrice(env);
    expect(db.raw.prepare("SELECT id FROM burn_quotes").all().map((r: any) => r.id)).toEqual(["two-hours"]);
  });

  it("refuses a quote for another tool and a cheap-tools-only miss", async () => {
    seed(MIN_SAMPLES);
    const q = (await makeQuote(env, gas, 1000n, team.address)) as BurnQuote;
    const other = byId("token-info") ?? byId("wallet-balances")!;
    expect(await checkBurn(env, other, await proofFor(q.quote, `0x${"cc".repeat(32)}`))).toMatchObject({ code: "wrong_tool" });
    const pricey = [...(await import("../shared/catalog")).RESOURCES].find((r) => Number(r.price) > 0.01)!;
    expect(await makeQuote(env, pricey, 50_000n, team.address)).toMatchObject({ off: "not_eligible" });
  });

  it("stops quoting when the week's budget is used, and never counts burns as stablecoin volume", async () => {
    db.raw.prepare("INSERT INTO settlements (resource, network, payer, amount, tx, at, asset, siro_wei) VALUES ('gas-now', 'eip155:4663', ?, 5000000, '0xdd', ?, 'SIRO', '1')").run(team.address.toLowerCase(), Math.floor(Date.now() / 1000));
    expect((await budget(env)).leftUsd).toBe(0);
    expect((await openFor(env, team.address, 0.001))?.off).toBe("budget_used");
  });

  it("caps one wallet at $1 a day", async () => {
    env = { ...env, SIRO_PAY_WEEKLY_USD: "100" } as Env;
    db.raw.prepare("INSERT INTO settlements (resource, network, payer, amount, tx, at, asset, siro_wei) VALUES ('gas-now', 'eip155:4663', ?, 1000000, '0xee', ?, 'SIRO', '1')").run(team.address.toLowerCase(), Math.floor(Date.now() / 1000));
    expect((await openFor(env, team.address, 0.001))?.off).toBe("wallet_daily");
  });
});
