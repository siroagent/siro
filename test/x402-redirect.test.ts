import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redirectedTo, x402fetch } from "../shared/x402client";

const bill = JSON.stringify({
  x402Version: 2,
  accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x1111111111111111111111111111111111111111", maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }],
});

describe("a bill that comes from another site", () => {
  let shop: Server, other: Server, shopUrl: string, otherUrl: string;
  const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

  beforeAll(async () => {
    other = createServer((_, res) => res.writeHead(402, { "content-type": "application/json" }).end(bill));
    otherUrl = await listen(other);
    shop = createServer((req, res) => {
      if (req.url === "/away") return void res.writeHead(307, { location: `${otherUrl}/pay` }).end();
      if (req.url === "/moved") return void res.writeHead(307, { location: "/pay" }).end();
      if (req.url === "/free") return void res.writeHead(307, { location: "/ok" }).end();
      if (req.url === "/ok") return void res.writeHead(200).end("ok");
      res.writeHead(402, { "content-type": "application/json" }).end(bill);
    });
    shopUrl = await listen(shop);
  });
  afterAll(() => { shop.close(); other.close(); });

  // Stops at the point where a payment would be approved and signed.
  const call = async (path: string) => {
    const seen = { approved: false, signer: false };
    const error = await x402fetch(`${shopUrl}${path}`, {}, {
      signer: async () => { seen.signer = true; throw new Error("signer asked"); },
      approve: () => { seen.approved = true; throw new Error("stop here"); },
    }).then(() => null, (e) => e);
    return { ...seen, error };
  };

  it("is refused before approval or signing, and the other site is named", async () => {
    const r = await call("/away");
    expect(r.error).toMatchObject({ code: "redirected" });
    expect(r.error.message).toContain(otherUrl);
    expect(r).toMatchObject({ approved: false, signer: false });
  });

  it("is paid as usual without a redirect, or with one on the same site", async () => {
    expect((await call("/pay")).approved).toBe(true);
    expect((await call("/moved")).approved).toBe(true);
  });

  it("does not matter when nothing is charged", async () => {
    expect((await call("/free")).error).toBeNull();
  });
});

describe("redirectedTo", () => {
  it("allows http to https on the same host only", () => {
    expect(redirectedTo("http://a.com/x", "https://a.com/x")).toBeNull();
    expect(redirectedTo("https://a.com/x", "http://a.com/x")).toBe("http://a.com");
    expect(redirectedTo("https://a.com/x", "https://www.a.com/x")).toBe("https://www.a.com");
    expect(redirectedTo("https://a.com/x", "https://a.com.evil.io/x")).toBe("https://a.com.evil.io");
  });
  it("has nothing to compare for a response made in code or a relative URL", () => {
    expect(redirectedTo("https://a.com/x", "")).toBeNull();
    expect(redirectedTo("/v1/gas-now", "https://siroagent.com/v1/gas-now")).toBeNull();
  });
});
