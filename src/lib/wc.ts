// WalletConnect: a wallet on another device, or another app on the same phone, connected through Reown's relay.
// Loaded only when the visitor picks it (src/lib/walletpick.ts), because the library is larger than the rest of a page.
import { UniversalProvider } from "@walletconnect/universal-provider";
import { EVM_PAY } from "../../shared/catalog";
import { CHAINS } from "./pay";

/** Public by design: every WalletConnect site sends it from the browser. It works on siroagent.com and localhost only. */
const PROJECT_ID = "9d8a75c20ce9dd93859cf97bb91bece7";
const METHODS = ["eth_requestAccounts", "eth_accounts", "personal_sign", "eth_signTypedData_v4", "eth_sendTransaction", "wallet_switchEthereumChain", "wallet_addEthereumChain"];
const ids = EVM_PAY.map((n) => `eip155:${CHAINS[n].id}`);
const chainName = (caip: string) => Object.values(CHAINS).find((c) => `eip155:${c.id}` === caip)?.name ?? caip;

type Session = { namespaces: Record<string, { accounts: string[]; chains?: string[] }>; peer: { metadata: { name: string } } };
export type Relay = { session?: Session; request(a: { method: string; params?: unknown[] }, chain?: string): Promise<any> };

/** An EIP-1193 wallet over a WalletConnect session. It sends each request on the chain last switched to, and only on
 *  chains the wallet approved: a wallet that does not know Robinhood Chain says so here, before anything is signed. */
export function sessionWallet(up: Relay) {
  const accounts = () => up.session?.namespaces.eip155?.accounts ?? [];
  const approved = () => [...new Set(accounts().map((a) => a.split(":").slice(0, 2).join(":")))];
  let chain = approved()[0];
  const name = () => up.session?.peer.metadata.name || "This wallet";
  return {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (!up.session) throw new Error("The WalletConnect session ended. Connect the wallet again.");
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [...new Set(accounts().map((a) => a.split(":")[2]))];
      if (method === "eth_chainId") return `0x${Number(chain.split(":")[1]).toString(16)}`;
      if (method !== "wallet_switchEthereumChain") return up.request({ method, params }, chain);
      const want = `eip155:${Number((params as [{ chainId: string }])[0].chainId)}`;
      if (!approved().includes(want)) await up.request({ method, params }, chain).catch(() => {});
      if (!approved().includes(want)) throw new Error(`${name()} did not offer ${chainName(want)}. Pay on ${approved().filter((c) => ids.includes(c)).map(chainName).join(" or ") || "another network"}, or connect another wallet.`);
      chain = want;
      return null;
    },
  };
}

let provider: ReturnType<typeof UniversalProvider.init> | null = null;
const client = () =>
  (provider ??= UniversalProvider.init({
    projectId: PROJECT_ID,
    telemetryEnabled: false,
    metadata: { name: "Siro", description: "Pay-per-call tools for AI agents", url: location.origin, icons: [`${location.origin}/icon-512.png`] },
  }).then((up) => {
    up.on("session_delete", () => dispatchEvent(new Event("siro:wallet-gone")));
    return up;
  })).catch((e) => {
    provider = null;
    throw e;
  });

const wallet = (up: Awaited<ReturnType<typeof UniversalProvider.init>>) => ({ info: { uuid: "walletconnect", name: up.session!.peer.metadata.name || "WalletConnect", icon: "", rdns: "" }, provider: sessionWallet(up as unknown as Relay) });

/** The wallet from an earlier visit, while its session lasts. */
export async function resume() {
  const up = await client();
  return up.session ? wallet(up) : null;
}

export async function forget() {
  const up = await client();
  if (up.session) await up.disconnect();
}

/** Starts a new connection. `onCode` gets the wc: code to show or open; resolves once the wallet approves. */
export async function pair(onCode: (uri: string) => void) {
  const up = await client();
  up.on("display_uri", onCode);
  try {
    await up.connect({ optionalNamespaces: { eip155: { chains: ids, methods: METHODS, events: ["accountsChanged", "chainChanged"], rpcMap: Object.fromEntries(EVM_PAY.map((n) => [CHAINS[n].id, CHAINS[n].rpcUrls.default.http[0]])) } } });
    return wallet(up);
  } finally {
    up.off("display_uri", onCode);
  }
}
