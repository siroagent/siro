import { describe, expect, it } from "vitest";
import { isPhone, metamaskLink } from "../src/lib/phone";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

describe("wallets on a phone", () => {
  it("knows phones and tablets from computers", () => {
    expect(isPhone("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1", 5)).toBe(true);
    expect(isPhone("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36", 5)).toBe(true);
    expect(isPhone(MAC, 5)).toBe(true); // iPadOS
    expect(isPhone(MAC, 0)).toBe(false);
    expect(isPhone("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36", 10)).toBe(false);
  });

  it("links to the same page inside MetaMask", () => {
    expect(metamaskLink("https://siroagent.com/tools/gas-now?ref=x#deck")).toBe("https://link.metamask.io/dapp/siroagent.com/tools/gas-now?ref=x");
  });
});
