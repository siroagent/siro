import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DOOR_CALLS, doorAt } from "../shared/season";

const pay = { verify: vi.fn(), settle: vi.fn(), run: vi.fn() };
vi.mock("../worker/x402", async (orig) => ({
  ...(await orig<typeof import("../worker/x402")>()),
  verifyPayment: (...a: unknown[]) => pay.verify(...a),
  settlePayment: (...a: unknown[]) => pay.settle(...a),
}));
vi.mock("../worker/run", async (orig) => ({ ...(await orig<typeof import("../worker/run")>()), execute: (...a: unknown[]) => pay.run(...a) }));

const FROM = "0x2222222222222222222222222222222222222222";
const TO = "0x1111111111111111111111111111111111111111";

/** The real schema on SQLite, behind the few D1 calls the worker makes. */
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0017_doors.sql", import.meta.url), "utf8"));
  db.exec("CREATE TABLE x402_nonces (nonce TEXT PRIMARY KEY, payer TEXT, at INTEGER)");
  db.exec("INSERT INTO doors (day, resource) VALUES (16, 'market-brief'), (17, 'new-pools')");
  const stmt = (sql: string, args: any[] = []): any => ({
    bind: (...a: any[]) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { db, DB: { prepare: (sql: string) => stmt(sql), batch: async () => [] } };
}

const used = (db: DatabaseSync, day = 16) => (db.prepare("SELECT used FROM doors WHERE day = ?").get(day) as { used: number }).used;

describe("winter doors", () => {
  let store: ReturnType<typeof d1>;
  let env: any;
  let v1: typeof import("../worker/v1").v1;
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 16, 9));
    store = d1();
    env = { TREASURY: TO, SOLANA_TREASURY: "", DB: store.DB };
    pay.verify.mockResolvedValue({ ok: true, payer: FROM });
    pay.settle.mockResolvedValue({ ok: true, tx: `0x${"cd".repeat(32)}`, payer: FROM });
    pay.run.mockResolvedValue({ text: "brief" });
    ({ v1 } = await import("../worker/v1"));
  });
  afterEach(() => vi.useRealTimers());

  const quote = async (id: string, headers = {}) => (await v1.request(`/${id}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }, env, ctx)).json() as any;
  let n = 0;
  const paid = async (id: string, value: string) => {
    const q = await quote(id);
    const accepted = { ...q.accepts[0], amount: value };
    const now = Math.floor(Date.now() / 1000);
    const nonce = `0x${(++n).toString(16).padStart(64, "0")}`;
    const p = { x402Version: 2, accepted, payload: { signature: `0x${"11".repeat(65)}`, authorization: { from: FROM, to: TO, value, validAfter: "0", validBefore: String(now + 100), nonce } } };
    return v1.request(`/${id}`, { method: "POST", headers: { "content-type": "application/json", "payment-signature": btoa(JSON.stringify(p)) }, body: "{}" }, env, ctx);
  };

  it("opens one door per UTC day, from the 16th to the 25th", () => {
    expect(doorAt(Date.UTC(2026, 11, 15, 23, 59, 59))).toBeNull();
    expect(doorAt(Date.UTC(2026, 11, 16))).toBe(16);
    expect(doorAt(Date.UTC(2026, 11, 25, 23, 59, 59))).toBe(25);
    expect(doorAt(Date.UTC(2026, 11, 26))).toBeNull();
    expect(doorAt(Date.UTC(2027, 11, 20))).toBeNull();
  });

  it("puts the door price in the 402 quote of that tool only", async () => {
    const q = await quote("market-brief");
    expect(q.accepts.every((a: any) => a.amount === "1000")).toBe(true);
    expect(q.door).toMatchObject({ day: 16, priceUsd: 0.001, fullPriceUsd: 0.03, callsLeft: DOOR_CALLS, until: "2026-12-17T00:00:00.000Z" });
    const other = await quote("new-pools");
    expect(other.accepts[0].amount).toBe("5000");
    expect(other.door).toBeUndefined();
  });

  it("goes back to the normal price at midnight UTC", async () => {
    await quote("market-brief");
    vi.setSystemTime(Date.UTC(2026, 11, 17));
    expect((await quote("market-brief")).accepts[0].amount).toBe("30000");
    expect((await quote("new-pools")).accepts[0].amount).toBe("1000");
  });

  it("charges the door price and counts the call", async () => {
    const res = await paid("market-brief", "1000");
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).receipt).toMatchObject({ amountUsd: 0.001, door: 16, fullPriceUsd: 0.03 });
    expect(used(store.db)).toBe(1);
  });

  it("gives the call back when the tool or the settlement fails", async () => {
    pay.run.mockRejectedValueOnce(new Error("down"));
    expect((await paid("market-brief", "1000")).status).toBe(502);
    expect(used(store.db)).toBe(0);
    pay.settle.mockResolvedValueOnce({ ok: false, code: "settle_failed", message: "no" });
    expect((await paid("market-brief", "1000")).status).toBe(402);
    expect(used(store.db)).toBe(0);
  });

  it("never runs more than the limit, even when the calls arrive together", async () => {
    store.db.exec(`UPDATE doors SET used = ${DOOR_CALLS - 3} WHERE day = 16`);
    pay.run.mockClear();
    const res = await Promise.all(Array.from({ length: 12 }, () => paid("market-brief", "1000")));
    expect(res.filter((r) => r.status === 200).length).toBe(3);
    expect(pay.run).toHaveBeenCalledTimes(3);
    expect(used(store.db)).toBe(DOOR_CALLS);
    expect((await quote("market-brief")).accepts[0].amount).toBe("30000");
  });

  it("refuses a door-price payment for a tool whose door is closed", async () => {
    pay.run.mockClear();
    expect((await paid("new-pools", "1000")).status).toBe(402);
    expect(pay.run).not.toHaveBeenCalled();
  });

  it("never names a closed door's tool", async () => {
    const { doorList } = await import("../worker/doors");
    const list = await doorList(env);
    expect(list.doors.length).toBe(10);
    expect(list.doors[0]).toMatchObject({ day: 16, state: "open", left: DOOR_CALLS, tool: { id: "market-brief" } });
    expect(list.doors.slice(1).every((d) => d.state === "locked" && d.tool === null)).toBe(true);
    expect(JSON.stringify(list)).not.toContain("new-pools");
  });

  it("keeps normal prices when the table cannot be read", async () => {
    store.db.exec("DROP TABLE doors");
    expect((await quote("market-brief")).accepts[0].amount).toBe("30000");
  });
});
