// Opens the local wallet for the CLI and the MCP server: key from the encrypted keystore,
// caps and network from config.json, spending remembered in spend.jsonl.
import { Siro, type Approval, type SpendEntry } from "./core.js";
import { appendSpend, hasWallet, loadKey, ownerConfig, rememberSolana, spendLog } from "./store.js";

/** The spend log, plus every entry this process has seen: emptying the file does not reset a running wallet's daily cap. */
function rememberedLedger() {
  const seen = new Map<string, SpendEntry>();
  return {
    entries: () => {
      for (const e of spendLog()) seen.set(JSON.stringify(e), e);
      return [...seen.values()];
    },
    record: (e: SpendEntry) => {
      seen.set(JSON.stringify(e), e);
      appendSpend(e);
    },
  };
}

type Approve = (a: Approval) => boolean | Promise<boolean>;

export function unlock(password: string, approve?: Approve) {
  if (!hasWallet()) throw new Error("No wallet yet. Run `siro init` first.");
  const key = loadKey(password);
  const c = ownerConfig(key);
  if (c.ignored) process.stderr.write("! config.json has caps above the defaults that were not set with your password, so the defaults apply. Set them again with `siro limits`.\n");
  const wm = new Siro({
    privateKey: key,
    baseUrl: process.env.SIRO_URL,
    network: c.network,
    limits: c.limits,
    ledger: rememberedLedger(),
    approve,
    rpc: { robinhood: process.env.SIRO_RPC_ROBINHOOD, base: process.env.SIRO_RPC_BASE, arbitrum: process.env.SIRO_RPC_ARBITRUM, polygon: process.env.SIRO_RPC_POLYGON, solana: process.env.SIRO_RPC_SOLANA },
  });
  if (wm.solanaAddress) rememberSolana(wm.solanaAddress);
  return { wm, mcpSwaps: () => ownerConfig(key).mcpSwaps === true };
}

export const openWallet = (password: string, approve?: Approve) => unlock(password, approve).wm;
