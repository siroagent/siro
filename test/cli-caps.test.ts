import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const home = mkdtempSync(join(tmpdir(), "siro-caps-"));
const file = join(home, "config.json");
const spend = join(home, "spend.jsonl");
const key = generatePrivateKey();
const address = privateKeyToAccount(key).address;
const write = (c: unknown) => writeFileSync(file, JSON.stringify(c));
const RAISED = { network: "base" as const, limits: { perPayment: 5, perDay: 20, perSwap: 100 }, mcpSwaps: true };

let store: typeof import("../cli/src/store");
let local: typeof import("../cli/src/local");

beforeAll(async () => {
  vi.stubEnv("SIRO_HOME", home);
  store = await import("../cli/src/store");
  local = await import("../cli/src/local");
  store.saveKey(key, address, "correct horse");
});
beforeEach(() => {
  write({});
  writeFileSync(spend, "");
});

describe("caps in config.json", () => {
  it("keeps caps the owner sealed", () => {
    write(store.sealConfig(key, RAISED));
    expect(store.ownerConfig(key)).toMatchObject(RAISED);
    expect(store.ownerConfig(key).ignored).toBeUndefined();
  });

  it("ignores raised caps that carry no seal, and turns swaps back off", () => {
    write(RAISED);
    expect(store.ownerConfig(key)).toEqual({ network: "base", limits: { perPayment: 0.1, perDay: 1, perSwap: 25 }, mcpSwaps: false, ignored: true });
  });

  it("ignores caps raised after sealing, or sealed with another key", () => {
    const sealed = store.sealConfig(key, RAISED);
    write({ ...sealed, limits: { ...sealed.limits, perDay: 5000 } });
    expect(store.ownerConfig(key)).toMatchObject({ limits: { perDay: 1 }, ignored: true });
    write(store.sealConfig(generatePrivateKey(), RAISED));
    expect(store.ownerConfig(key)).toMatchObject({ limits: { perPayment: 0.1 }, ignored: true });
  });

  it("needs no seal for caps at or below the defaults", () => {
    write({ limits: { perPayment: 0.02, perDay: 0.5, perSwap: 5 } });
    expect(store.ownerConfig(key)).toEqual({ network: "robinhood", limits: { perPayment: 0.02, perDay: 0.5, perSwap: 5 }, mcpSwaps: false });
  });

  it("falls back to the default for a cap that is not a positive number", () => {
    write({ limits: { perPayment: "lots", perDay: null, perSwap: -1 } });
    expect(store.ownerConfig(key).limits).toEqual({ perPayment: 0.1, perDay: 1, perSwap: 25 });
  });

  it("the network can change without touching the seal", () => {
    write({ ...store.sealConfig(key, RAISED), network: "polygon" });
    expect(store.ownerConfig(key)).toMatchObject({ network: "polygon", limits: RAISED.limits });
  });

  it("a running wallet re-reads whether swaps from MCP are allowed", () => {
    const { wm, mcpSwaps } = local.unlock("correct horse");
    expect(wm.limits.perPayment).toBe(0.1);
    write({ mcpSwaps: true });
    expect(mcpSwaps()).toBe(false);
    write(store.sealConfig(key, { network: "robinhood", limits: { perPayment: 0.1, perDay: 1, perSwap: 25 }, mcpSwaps: true }));
    expect(mcpSwaps()).toBe(true);
  });
});

describe("the daily cap and spend.jsonl", () => {
  const row = (usd: unknown, tx: string) => JSON.stringify({ at: Date.now(), kind: "resource", what: "a", usd, network: "robinhood", tx, payer: address }) + "\n";

  it("still counts what a running wallet has seen after the file is emptied", () => {
    writeFileSync(spend, row(0.9, "0x1"));
    const { wm } = local.unlock("correct horse");
    expect(wm.spentToday()).toBeCloseTo(0.9, 9);
    writeFileSync(spend, "");
    expect(wm.spentToday()).toBeCloseTo(0.9, 9);
    expect(readFileSync(spend, "utf8")).toBe("");
  });

  it("does not let a negative or non-numeric entry lower the day's spend", () => {
    writeFileSync(spend, row(0.9, "0x1") + row(-5, "0x2") + row("x", "0x3"));
    expect(local.unlock("correct horse").wm.spentToday()).toBeCloseTo(0.9, 9);
  });
});
