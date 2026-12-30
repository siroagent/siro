import { describe, expect, it } from "vitest";
import { isPhone, codeLinks, walletAppLinks } from "../src/lib/phone";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

describe("wallets on a phone", () => {
  it("knows phones and tablets from computers", () => {
    expect(isPhone("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1", 5)).toBe(true);
    expect(isPhone("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36", 5)).toBe(true);
    expect(isPhone(MAC, 5)).toBe(true); // iPadOS
    expect(isPhone(MAC, 0)).toBe(false);
    expect(isPhone("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36", 10)).toBe(false);
  });

  it("opens the same page in every wallet app", () => {
    const page = "https://siroagent.com/tools/gas-now?ref=x";
    const links = walletAppLinks(`${page}#deck`);
    expect(links.map((l) => l.name)).toEqual(["MetaMask", "Phantom", "Rabby", "Coinbase Wallet", "OKX Wallet", "Bitget Wallet", "imToken"]);
    for (const l of links) {
      expect(l.href).toMatch(/^https:\/\//);
      expect(l.href).not.toContain("deck");
      expect(decodeURIComponent(decodeURIComponent(l.href))).toContain("siroagent.com/tools/gas-now?ref=x");
    }
    expect(links[1].href).toBe(`https://phantom.com/ul/browse/${encodeURIComponent(page)}?ref=https%3A%2F%2Fsiroagent.com`);
    expect(new URL(new URL(links[4].href).searchParams.get("deeplink")!).searchParams.get("dappUrl")).toBe(page);
    expect(new URL(links[5].href).searchParams.get("url")).toBe(page);
  });

  it("hands a WalletConnect code to every wallet app", () => {
    const uri = "wc:abc@2?relay-protocol=irn&symKey=ff";
    const links = codeLinks(uri);
    for (const l of links.slice(0, -1)) expect(new URL(l.href).searchParams.get("uri")).toBe(uri);
    expect(links[0].href.startsWith("trust://wc?uri=wc%3A")).toBe(true);
    expect(links.at(-1)!.href).toBe(uri);
  });
});
