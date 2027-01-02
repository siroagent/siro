interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  AI: Ai;
  /** Comma-separated origins allowed to use the free agent endpoint. */
  ALLOWED_ORIGINS: string;
  /** Where EVM x402 payments land (USDG on Robinhood Chain; USDC on Base, Arbitrum, Polygon). Empty = payments off. */
  TREASURY: string;
  /** Where Solana USDC payments land (a base58 wallet address). Empty = Solana is not offered. */
  SOLANA_TREASURY?: string;
  /** x402 facilitator (verify + settle). */
  FACILITATOR_URL: string;
  /** Optional RPC overrides. */
  RPC_URL?: string;
  BASE_RPC_URL?: string;
  IP_SALT: string;
  /** Optional Solana RPC tried first by /api/solana. */
  SOLANA_RPC_URL?: string;
  /** Secret, optional: CoinGecko API key (Demo "CG-…" or Pro) for GeckoTerminal data from Workers. */
  CG_API_KEY?: string;
  /** Secrets, optional: Coinbase CDP API key. When set, Base payments settle through the CDP
   *  facilitator (which lists the resources in the x402 Bazaar), and Arbitrum, Polygon and Solana
   *  are offered, since only CDP settles those. */
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  /** Optional: base64 ed25519 public key behind /.well-known/mcp-registry-auth. */
  MCP_REGISTRY_PUBKEY?: string;
  /** Optional: Glama ownership claim behind /.well-known/glama.json. */
  GLAMA_CLAIM?: string;
  /** R2 bucket where Replicate outputs are kept (Replicate deletes its own copy after an hour). Optional. */
  MEDIA?: R2Bucket;
  /** Secret, optional: Replicate API token. Premium LLM, image, video and audio resources are offered only when set. */
  REPLICATE_API_TOKEN?: string;
  /** Owner alerts by email (worker/credit.ts). It can only send to addresses verified in Email Routing. */
  ALERTS?: SendEmail;
  /** Secret, optional: where owner alerts go. */
  ALERT_EMAIL?: string;
  /** Second host for tools that have one, used while Replicate refuses jobs (worker/backup.ts): "on", anything else = off. */
  TENSORGRID_BACKUP?: string;
  /** Secret, optional: private key of the wallet that pays TensorGrid in USDG. It should hold a few dollars and nothing else. */
  TENSORGRID_WALLET_KEY?: string;
  /** USD a UTC day the backup may spend. Unset = 1. */
  TENSORGRID_DAILY_USD?: string;
  /** Secret, optional: Octio API key (prepaid CREDIT). The Octio market data tools are offered only when set. */
  OCTIO_API_KEY?: string;
  /** Paying by burning $SIRO (worker/siropay.ts): "off" (default), "team" (Siro's own wallets only) or "on". */
  SIRO_PAY?: string;
  /** USD a week Siro covers for calls paid by burning $SIRO. 0 or unset = no $SIRO quotes. */
  SIRO_PAY_WEEKLY_USD?: string;
  /** Prepaid balances for robot accounts (worker/prepaid.ts): "off" (default), "team" (Siro's own wallets and PREPAID_TESTERS) or "on". */
  PREPAID?: string;
  /** Comma-separated accounts let in while PREPAID is "team". */
  PREPAID_TESTERS?: string;
  /** .dev.vars only: lets localhost run resources without paying (header x-dev-free: 1). */
  DEV_FREE?: string;
}
