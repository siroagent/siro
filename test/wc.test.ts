import { describe, expect, it, vi } from "vitest";
import { sessionWallet, type Relay } from "../src/lib/wc";

const A = "0x1111111111111111111111111111111111111111";
const relay = (chains: number[], onRequest: (up: Relay, a: { method: string }) => unknown = () => "0xsig") => {
  const up: Relay = {
    session: { namespaces: { eip155: { accounts: chains.map((c) => `eip155:${c}:${A}`) } }, peer: { metadata: { name: "Test Wallet" } } },
    request: vi.fn(async (a) => onRequest(up, a)),
  };
  return up;
};
const to = (id: number) => ({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${id.toString(16)}` }] });

describe("a WalletConnect wallet", () => {
  it("signs on the chain it was switched to, without asking the wallet to switch to one it approved", async () => {
    const up = relay([8453, 4663]);
    const w = sessionWallet(up);
    expect(await w.request({ method: "eth_requestAccounts" })).toEqual([A]);
    await w.request(to(4663));
    expect(up.request).not.toHaveBeenCalled();
    expect(await w.request({ method: "eth_chainId" })).toBe("0x1237");
    await w.request({ method: "eth_signTypedData_v4", params: [A, "{}"] });
    expect(up.request).toHaveBeenLastCalledWith({ method: "eth_signTypedData_v4", params: [A, "{}"] }, "eip155:4663");
  });

  it("names the networks that work when the wallet does not offer the one asked for", async () => {
    const w = sessionWallet(relay([1, 8453]));
    await expect(w.request(to(4663))).rejects.toThrow("Test Wallet did not offer Robinhood Chain. Pay on Base, or connect another wallet.");
  });

  it("takes a chain the wallet adds when asked", async () => {
    const w = sessionWallet(relay([8453], (up) => void up.session!.namespaces.eip155.accounts.push(`eip155:4663:${A}`)));
    await w.request(to(4663));
    expect(await w.request({ method: "eth_chainId" })).toBe("0x1237");
  });

  it("refuses to sign after the wallet ended the session", async () => {
    const up = relay([8453]);
    const w = sessionWallet(up);
    up.session = undefined;
    await expect(w.request({ method: "personal_sign", params: [] })).rejects.toThrow("session ended");
  });
});
