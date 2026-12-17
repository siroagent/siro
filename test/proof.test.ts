import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FUNDED_PAYERS, PARTNER_TEST_PAYERS, PROOF_PAYERS, mediaKeyOf, outsideTeam, resultReceipt } from "../worker/proof";
import { FUNDED, PARTNER_TEST, TEAM, countable } from "../tools/buyback-core.mjs";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("resultReceipt", () => {
  it("hashes JSON.stringify(result), the exact text a payer can recompute", async () => {
    const result = { network: "robinhood", block: 123686815, gasPriceGwei: 0.020068 };
    const rr = await resultReceipt(result);
    expect(rr.sha).toBe(sha(JSON.stringify(result)));
    expect(rr.bytes).toBe(Buffer.byteLength(JSON.stringify(result)));
    expect(rr.kind).toBe("data");
  });

  it("counts bytes, not characters, for non-ASCII text", async () => {
    const rr = await resultReceipt({ text: "café ☕" });
    expect(rr.bytes).toBe(Buffer.byteLength(JSON.stringify({ text: "café ☕" })));
    expect(rr.kind).toBe("text");
  });

  it("names the kind of media a result carries", async () => {
    expect((await resultReceipt({ image: "https://siroagent.com/media/a.jpg" })).kind).toBe("image");
    expect((await resultReceipt({ video: "https://siroagent.com/media/a.mp4" })).kind).toBe("video");
    expect((await resultReceipt({ audio: "https://siroagent.com/media/a.mp3" })).kind).toBe("audio");
  });

  it("handles results that are not objects", async () => {
    expect((await resultReceipt(null)).sha).toBe(sha("null"));
    expect((await resultReceipt("plain")).kind).toBe("data");
  });
});

describe("mediaKeyOf", () => {
  it("reads the R2 key from a Siro media link", () => {
    expect(mediaKeyOf({ image: "https://siroagent.com/media/2026-11-26/z-image-turbo-abc.jpg" })).toBe("2026-11-26/z-image-turbo-abc.jpg");
  });

  it("ignores links that are not Siro media or try to climb out of the bucket", () => {
    expect(mediaKeyOf({ image: "https://example.com/pic.jpg" })).toBeNull();
    expect(mediaKeyOf({ image: "https://siroagent.com/media/../secret" })).toBeNull();
    expect(mediaKeyOf({ text: "no media" })).toBeNull();
  });
});

describe("proof payers", () => {
  it("are stored lowercase, so the lookup matches any checksum casing", () => {
    for (const p of PROOF_PAYERS) expect(p).toBe(p.toLowerCase());
  });
});

describe("outsideTeam", () => {
  const team = [...PROOF_PAYERS];
  it("drops team wallets, counts returning payers and takes the largest wallet out", () => {
    const o = outsideTeam([
      { payer: team[0].toUpperCase(), calls: 90, amount: 8_000_000, days: 5 },
      { payer: "0xaaa", calls: 50, amount: 7_000_000, days: 2 },
      { payer: "0xbbb", calls: 30, amount: 3_000_000, days: 1 },
      { payer: "0xccc", calls: 4, amount: 1_000_000, days: 3 },
    ]);
    expect(o).toMatchObject({ payers: 3, paidCalls: 84, volumeUsd: 11, returning: 2 });
    expect(o.largestShare).toBeCloseTo(7 / 11);
    expect(o.withoutLargest).toEqual({ payers: 2, paidCalls: 34, volumeUsd: 4 });
  });
  it("leaves out funded and partner test wallets, like the buyback", () => {
    const o = outsideTeam([
      { payer: [...FUNDED_PAYERS][0], calls: 2, amount: 2_000, days: 1 },
      { payer: [...PARTNER_TEST_PAYERS][0].toUpperCase(), calls: 1, amount: 1_000, days: 1 },
      { payer: "0xaaa", calls: 1, amount: 1_000, days: 1 },
    ]);
    expect(o).toMatchObject({ payers: 1, paidCalls: 1 });
  });
  it("leaves out the team's Solana wallet as the ledger spells it", () => {
    const sol = "8H11mpcCksCPHnaSxAWaDydcThE2rmDNN9az5kPXR99";
    const o = outsideTeam([
      { payer: sol, calls: 1, amount: 1_000, days: 1 },
      { payer: "0xaaa", calls: 1, amount: 1_000, days: 1 },
    ]);
    expect(o).toMatchObject({ payers: 1, paidCalls: 1 });
    expect(countable([{ id: 1, payer: sol, resource: "gas-now", status: "confirmed" }], new Set(["gas-now"]), 0)).toEqual([]);
  });
  it("uses the same wallet lists as the buyback tool", () => {
    expect([...PROOF_PAYERS].sort()).toEqual([...TEAM].sort());
    expect([...FUNDED_PAYERS].sort()).toEqual([...FUNDED].sort());
    expect([...PARTNER_TEST_PAYERS].sort()).toEqual([...PARTNER_TEST].sort());
  });
  it("is all zeros with no outside payer", () => {
    const o = outsideTeam([{ payer: team[1], calls: 3, amount: 31_000, days: 1 }]);
    expect(o).toMatchObject({ payers: 0, paidCalls: 0, returning: 0, largestShare: 0 });
  });
});
