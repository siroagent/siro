# siroagent

The `siro` command, SDK and MCP server from [siroagent.com](https://siroagent.com).

An x402 wallet for agents. It pays on Robinhood Chain, Base, Solana, Arbitrum and Polygon from one local, encrypted key that can:

- **call** Siro's pay-per-call resources (LLMs, image and audio models, web reading, on-chain data, tokenized stocks, prediction markets)
- **discover** third-party x402 services in the open x402 index and **pay** them
- **swap** tokens through the KyberSwap aggregator

Every payment is checked against a per-payment cap and a daily cap before anything is signed. Swaps have their own per-swap cap. Payments settle in USDG on Robinhood Chain or USDC on Solana, Base, Arbitrum or Polygon and are gasless; swaps need a little ETH for gas.

## Install

```bash
npm i -g siroagent
siro init
```

Needs Node 20 or newer. The package is `siroagent`; the one named `siro` on npm is not ours. To look around without installing or making a wallet: `npx siroagent resources`.

`init` creates a key and encrypts it with your password (scrypt + AES-256-GCM) in `~/.siro/keystore.json`. Back it up with `siro export-key`. Then send a few dollars of USDC on Solana to the Solana address it prints, or USDG (Robinhood Chain) or USDC (Base, Arbitrum, Polygon) to its EVM address.

The Solana address comes from the same key (derived with HMAC-SHA256), so one backup covers both. `siro export-key --solana` prints the Solana secret key in the form Phantom and Solflare import. `siro address` shows both addresses.

## CLI

```bash
siro balance
siro limits --per-payment 0.1 --per-day 1 --per-swap 25 --network robinhood
siro resources stock
siro call prediction-markets query="fed rates"
siro call llm-auto prompt="Summarise this in two lines" tier=fast   # cheapest model that fits
siro call flux-2-dev prompt="a chrome ball on brushed aluminium" --out tile.png
siro discover weather
siro pay https://x402.agentindex.world/weather city=Austin
siro swap 0.01 ETH USDG
siro history
```

Add `--yes` to skip the confirmation prompt (caps still apply), `--network base`, `arbitrum`, `polygon` or `solana` to pay in USDC on that network (swaps run on `robinhood` or `base`). Set `SIRO_PASSWORD` to avoid the password prompt in scripts.

**Raising a cap needs the owner.** `siro limits` asks for the wallet password, typed in a terminal, before it raises a cap or turns on swaps from MCP. It does not take the password from `SIRO_PASSWORD`. Caps above the defaults are sealed with the wallet key, so a program that edits `config.json` gets the default caps back ($0.10 a payment, $1 a day, $25 a swap). Lowering a cap below the defaults needs no password.

**The daily cap also reads the chain.** On Robinhood Chain, Base, Arbitrum and Polygon each payment signs with the day's next numbered nonce, made from the wallet key, and the token contract remembers every nonce it settled. Before paying, Siro asks the contract on all four networks how many of today's nonces are used, whichever network the payment goes to. Payments that show there but not in `spend.jsonl` count at the full per-payment cap, so emptying or deleting the file does not give the day a fresh cap on any network. "Today" is a UTC day taken from the time of the chain's latest block, not from the computer, so changing the time zone or the clock does not start a new day; the cap starts over at 00:00 UTC. If any of the four chains does not answer, Siro does not pay and says so; it never falls back to the file. The count always reads public RPCs built into the CLI (with fallbacks): `SIRO_RPC_*` does not change it. On Solana the count still comes from the file only, so a program that can delete the file can start the day over there; keep a Solana balance small or empty if that matters to you.

This does not protect against a program that can read your password, for example from the MCP client's config: with the password it can decrypt the key itself. Keep the balance small.

**$SIRO holders.** `siro holder` shows what the wallet holds on Robinhood Chain. With 1,000,000 $SIRO every Siro tool is quoted 25% lower and Siro's own data tools (gas-now, wallet-balances, token-snapshot, contract-check, new-pools, stock-tokens, prediction-markets) run free 10 times a day; with 10,000,000 it is 50% and 30. `siro call` uses both on its own: a free run while the day's allowance lasts, the holder price otherwise. `--no-free` always pays. Payments stay in USDG or USDC; $SIRO is never spent.

## MCP server

Give Claude Desktop, Cursor or any MCP client the same wallet:

```json
{
  "mcpServers": {
    "siro": {
      "command": "siro",
      "args": ["mcp"],
      "env": { "SIRO_PASSWORD": "your wallet password" }
    }
  }
}
```

Tools: `siro_wallet`, `siro_resources`, `siro_call`, `siro_discover`, `siro_pay`, `siro_swap_quote`, `siro_swap`, `siro_history`. Swaps from MCP are off until you run `siro limits --mcp-swaps on`.

## SDK

```ts
import { Siro } from "siroagent";

const wm = new Siro({ privateKey: process.env.AGENT_KEY as `0x${string}`, limits: { perPayment: 0.05, perDay: 2 } });

const { result, receipt } = await wm.call("stock-signal", { symbol: "TSLA" });
const services = await wm.discover("token price");
const paid = await wm.pay(services[0].url, { method: "POST", input: { symbol: "ETH" }, network: "base" });
const quote = await wm.swapQuote("ETH", "USDG", "0.01");
await wm.swap(quote);
```

Pass `approve: (a) => boolean` to confirm each payment or swap yourself, and `ledger` to persist spending for the daily cap. Lower level: `x402fetch(url, init, { signer })` pays any x402 v1 or v2 endpoint. It is Siro's own client (`shared/x402client.ts`), not a wrapper around an x402 SDK.

## Files

`~/.siro/keystore.json` (encrypted key), `config.json` (caps, network), `spend.jsonl` (history; the daily cap also checks the chain, see above). Override the folder with `SIRO_HOME`, the RPCs with `SIRO_RPC_ROBINHOOD` / `SIRO_RPC_BASE` (not used for the daily-cap count).

Docs: https://siroagent.com/docs#cli · MIT
