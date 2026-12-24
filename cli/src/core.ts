// The Siro SDK. One class for an agent that holds its own key:
//   call()     pay-per-call Siro resources over x402
//   discover() search the open x402 index for third-party services
//   pay()      call any x402 URL and pay it (USDG on Robinhood Chain; USDC on Solana, Base, Arbitrum, Polygon)
//   swapQuote() / swap()  trade tokens through the KyberSwap aggregator
// Every payment is checked against per-payment and daily caps before anything is signed;
// swaps are checked against a per-swap cap. Nothing is ever sent to Siro but the signed
// payment header the x402 protocol requires.
import { createPublicClient, createWalletClient, encodePacked, erc20Abi, fallback, formatUnits, http, keccak256, type Hex, type LocalAccount, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arbitrum, base, polygon, robinhood } from "viem/chains";
import { TOKENS, executeSwap, quoteSwap, resolveToken, type Net as SwapNet, type SwapQuote, type Token } from "../../shared/swap";
import { latestBlockhash, solanaBalances, solanaKeyFromEvm, type SolanaPayer } from "../../shared/solana";
import { CHAIN_KEYS, EVM_CHAINS, PAY_CHAINS, x402fetch, X402Error, type ChainKey, type Requirement } from "../../shared/x402client";
import { FREE_TOOLS, PASS_MAX_SECONDS, passMessage } from "../../shared/holder";

/** A payment network. Swaps run on Robinhood Chain and Base only. */
export type Net = ChainKey;
type EvmNet = Exclude<Net, "solana">;
export const NETS: Net[] = CHAIN_KEYS;
export const isNet = (v: unknown): v is Net => NETS.includes(v as Net);
const isSwapNet = (v: unknown): v is SwapNet => v === "robinhood" || v === "base";
export type Limits = { perPayment: number; perDay: number; perSwap: number };
export type SpendEntry = { at: number; kind: "resource" | "service" | "swap"; what: string; usd: number; network: Net; tx: string | null; payer: string };
export type Approval = { kind: SpendEntry["kind"]; what: string; usd: number; network: Net; detail?: string };

export type SiroOptions = {
  /** A 0x private key, or pass `account` (any viem LocalAccount). A private key also gives the
   *  wallet its Solana side (derived from it); with `account`, pass `solana` to pay on Solana. */
  privateKey?: Hex;
  account?: LocalAccount;
  /** Signs Solana payments. Derived from `privateKey` when not given. */
  solana?: Omit<SolanaPayer, "blockhash">;
  /** Read-only: a Solana address for balances when there is no key. */
  solanaAddress?: string;
  /** Default https://siroagent.com */
  baseUrl?: string;
  /** Preferred payment network. Default robinhood (USDG); base, arbitrum, polygon and solana pay in USDC. */
  network?: Net;
  limits?: Partial<Limits>;
  /** Where spending is remembered for the daily cap. Default: in memory. */
  ledger?: { entries(): SpendEntry[]; record(e: SpendEntry): void };
  /** Called before every payment or swap. Return false to refuse. Default: allow within caps. */
  approve?: (a: Approval) => boolean | Promise<boolean>;
  /** Testing hook: answers EIP-3009 authorizationState instead of the chain. */
  authorizationState?: (net: Net, token: Hex, authorizer: Hex, nonce: Hex) => Promise<boolean>;
  /** Testing hook: the latest block time in ms, instead of asking the chain. */
  chainTime?: (net: Net) => Promise<number>;
  /** RPC URLs per network. Solana defaults to `${baseUrl}/api/solana`. */
  rpc?: Partial<Record<Net, string>>;
};

export class SiroError extends Error {
  constructor(
    public code: string,
    message: string,
    /** For a call that failed after the payment was signed: Siro's notCharged proof and this wallet's own on-chain check of it. */
    public detail?: { notCharged: NotCharged; onChain: OnChainCheck | null },
  ) {
    super(message);
  }
}

export type NotCharged = { network: string; token: string; from?: string; nonce?: string; validBefore?: number; check: string };
export type OnChainCheck = { chain: string; token: string; used: boolean; usableUntil: string; expired: boolean };

const AUTH_STATE_ABI = [{ type: "function", name: "authorizationState", stateMutability: "view", inputs: [{ name: "authorizer", type: "address" }, { name: "nonce", type: "bytes32" }], outputs: [{ type: "bool" }] }] as const;

const CHAINS = { robinhood, base, arbitrum, polygon } as const;
/** Public RPCs the daily-cap count reads, tried in order. Built in on purpose: SIRO_RPC_* never applies to it. */
const CAP_RPCS: Record<EvmNet, string[]> = {
  robinhood: ["https://robinhood.drpc.org", robinhood.rpcUrls.default.http[0]],
  base: [base.rpcUrls.default.http[0], "https://base-rpc.publicnode.com", "https://base.drpc.org"],
  arbitrum: [arbitrum.rpcUrls.default.http[0], "https://arbitrum-one-rpc.publicnode.com", "https://arbitrum.drpc.org"],
  polygon: [polygon.rpcUrls.default.http[0], "https://polygon-bor-rpc.publicnode.com"],
};
/** A UTC day: its key in the payment nonces and its first millisecond. */
const utcDay = (ms: number) => {
  const d = new Date(ms);
  return { key: `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`, start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) };
};
export const DEFAULT_LIMITS: Limits = { perPayment: 0.1, perDay: 1, perSwap: 25 };

export class Siro {
  readonly account: LocalAccount;
  readonly baseUrl: string;
  network: Net;
  limits: Limits;
  private ledger: NonNullable<SiroOptions["ledger"]>;
  private approveFn?: SiroOptions["approve"];
  private rpc: Partial<Record<Net, string>>;
  private clients: Partial<Record<EvmNet, PublicClient>> = {};
  private authClients: Partial<Record<EvmNet, PublicClient>> = {};
  /** Seed for the day's payment nonces, derived from the key; null when the wallet was given an account instead. */
  private nonceSeed: Hex | null;
  private planned = new WeakMap<Requirement, Hex>();
  private authState?: SiroOptions["authorizationState"];
  private chainTime?: SiroOptions["chainTime"];
  /** The day the last cap check ran on, taken from the chain. */
  private capDay: { key: string; start: number } | null = null;
  readonly solana: SolanaPayer | null;
  readonly solanaAddress: string | null;

  constructor(o: SiroOptions) {
    const account = o.account ?? (o.privateKey ? privateKeyToAccount(o.privateKey) : null);
    if (!account) throw new SiroError("no_account", "Pass privateKey or account.");
    this.account = account;
    this.baseUrl = (o.baseUrl ?? "https://siroagent.com").replace(/\/$/, "");
    this.network = o.network ?? "robinhood";
    this.limits = { ...DEFAULT_LIMITS, ...o.limits };
    const mem: SpendEntry[] = [];
    this.ledger = o.ledger ?? { entries: () => mem, record: (e) => void mem.push(e) };
    this.approveFn = o.approve;
    this.rpc = o.rpc ?? {};
    this.nonceSeed = o.privateKey ? keccak256(encodePacked(["bytes32", "string"], [o.privateKey, "siro day nonces v1"])) : null;
    this.authState = o.authorizationState;
    this.chainTime = o.chainTime;
    const sol = o.solana ?? (o.privateKey ? solanaKeyFromEvm(o.privateKey) : null);
    const solRpc = this.rpc.solana ?? `${this.baseUrl}/api/solana`;
    this.solana = sol ? { address: sol.address, sign: sol.sign, blockhash: () => latestBlockhash(solRpc) } : null;
    this.solanaAddress = sol?.address ?? o.solanaAddress ?? null;
  }

  get address() {
    return this.account.address;
  }

  client(n: EvmNet): PublicClient {
    return (this.clients[n] ??= createPublicClient({ chain: CHAINS[n], transport: http(this.rpc[n]) }) as PublicClient);
  }

  /** USD spent today (from 00:00 UTC) on payments, not counting swaps. The cap check passes the day the chain gives. */
  spentToday(start = utcDay(Date.now()).start): number {
    return this.ledger
      .entries()
      .filter((e) => e.kind !== "swap" && e.at >= start && (e.payer.toLowerCase() === this.address.toLowerCase() || e.payer === this.solanaAddress))
      .reduce((a, e) => a + (typeof e.usd === "number" && e.usd > 0 ? e.usd : 0), 0);
  }

  /**
   * EVM payments sign with nonces counted from 0 each day, derived from the key so only this wallet can
   * reproduce them. The token contract remembers every nonce it settled, so the chain says how many payments
   * this wallet made today on that token, whatever spend.jsonl says. Returns that count, which is also the
   * next nonce to use. Returns null only where there is no chain count to take: an account given without its
   * key, or Solana. When the chain cannot be asked, it throws and nothing is paid.
   * The count always reads built-in public RPCs (CAP_RPCS), never SIRO_RPC_* (an address the agent could set).
   * Nonces settle in order because each payment takes the first one not yet used.
   */
  private async paidTodayOnChain(req: Requirement, day = this.capDay?.key ?? utcDay(Date.now()).key): Promise<number | null> {
    if (!this.nonceSeed || req.chain.vm === "svm") return null;
    const net = req.chain.key as EvmNet;
    const used = (i: number) => {
      const nonce = this.dayNonce(req, i, day);
      if (this.authState) return this.authState(net, req.asset as Hex, this.address, nonce);
      return this.capClient(net).readContract({ address: req.asset as Hex, abi: AUTH_STATE_ABI, functionName: "authorizationState", args: [this.address, nonce] }) as Promise<boolean>;
    };
    try {
      if (!(await used(0))) return 0;
      let lo = 0;
      let hi = 1;
      while (await used(hi)) {
        lo = hi;
        hi *= 2;
        if (hi > 1 << 16) return hi;
      }
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (await used(m)) lo = m;
        else hi = m;
      }
      return hi;
    } catch (e: any) {
      throw new SiroError(
        "cap_check_failed",
        `Could not read today's payments from ${req.chain.name} (${e?.shortMessage ?? e?.message ?? "no answer"}), so the daily cap cannot be checked. Nothing was paid. Try again in a moment, or pay on another network with --network.`,
      );
    }
  }

  private capClient(net: EvmNet): PublicClient {
    return (this.authClients[net] ??= createPublicClient({ chain: CHAINS[net], transport: fallback(CAP_RPCS[net].map((u) => http(u, { retryCount: 1, timeout: 8000 }))) }) as PublicClient);
  }

  /**
   * Today, as the chain says it: the latest block's time on that network, read from the built-in RPCs, as a UTC
   * day. The machine's clock and time zone play no part, so changing either does not start a new day.
   */
  private async chainDay(net: EvmNet) {
    try {
      const ms = this.chainTime ? await this.chainTime(net) : Number((await this.capClient(net).getBlock({ blockTag: "latest" })).timestamp) * 1000;
      if (!Number.isFinite(ms) || ms <= 0) throw new Error("no block time");
      return utcDay(ms);
    } catch (e: any) {
      throw new SiroError("cap_check_failed", `Could not read today's date from ${CHAINS[net].name} (${e?.shortMessage ?? e?.message ?? "no answer"}), so the daily cap cannot be checked. Nothing was paid. Try again in a moment.`);
    }
  }

  /**
   * The daily-cap count across every EVM network, not only the one being paid on: payments the chain shows today
   * that spend.jsonl does not, and the paying network's next nonce. Any network that does not answer stops the payment.
   */
  private async capCount(req: Requirement): Promise<{ missing: number; next: number | null } | null> {
    if (!this.nonceSeed) return null;
    const day = (this.capDay = await this.chainDay(req.chain.vm === "evm" ? (req.chain.key as EvmNet) : "robinhood"));
    const counts = await Promise.all(EVM_CHAINS.map((c) => this.paidTodayOnChain(c.key === req.chain.key ? req : ({ chain: c, asset: c.stable } as Requirement), day.key)));
    let missing = 0;
    let next: number | null = null;
    EVM_CHAINS.forEach((c, i) => {
      missing += this.missingFromLog(c.key, counts[i] ?? 0, day.start);
      if (c.key === req.chain.key) next = counts[i];
    });
    return { missing, next };
  }

  private dayNonce(req: Requirement, i: number, day = this.capDay?.key ?? utcDay(Date.now()).key): Hex {
    return keccak256(encodePacked(["bytes32", "string"], [this.nonceSeed!, `${req.chain.key}|${req.asset.toLowerCase()}|${day}|${i}`]));
  }

  /** Payments the chain shows for today on this network that spend.jsonl does not. */
  private missingFromLog(net: Net, onChain: number, start: number): number {
    const logged = this.ledger.entries().filter((e) => e.kind !== "swap" && e.network === net && e.at >= start && e.payer.toLowerCase() === this.address.toLowerCase()).length;
    return Math.max(0, onChain - logged);
  }

  private async gate(a: Approval, missing = 0, start?: number) {
    if (a.kind === "swap") {
      if (a.usd > this.limits.perSwap) throw new SiroError("over_swap_cap", `$${a.usd.toFixed(2)} is above the per-swap cap of $${this.limits.perSwap}.`);
    } else {
      // Each refusal names the command that allows it. Caps are only ever raised by the wallet owner.
      if (a.usd > this.limits.perPayment) {
        const day = a.usd > this.limits.perDay ? ` --per-day ${a.usd}` : "";
        throw new SiroError("over_payment_cap", `$${a.usd} is above the per-payment cap of $${this.limits.perPayment}. To allow it, the wallet owner can run: siro limits --per-payment ${a.usd}${day}`);
      }
      // A payment the log lost counts at the full per-payment cap: its amount is unknown, so assume the most it could have been.
      const spent = this.spentToday(start) + missing * this.limits.perPayment;
      if (spent + a.usd > this.limits.perDay + 1e-9) {
        const need = Math.ceil(spent + a.usd);
        const lost = missing ? `, counting ${missing} payment${missing > 1 ? "s" : ""} made today that spend.jsonl does not show at the per-payment cap` : "";
        throw new SiroError("over_daily_cap", `This would pass the daily cap of $${this.limits.perDay} ($${spent.toFixed(4)} spent today${lost}). To allow it, the wallet owner can run: siro limits --per-day ${need}`);
      }
    }
    if (this.approveFn && !(await this.approveFn(a))) throw new SiroError("declined", "Declined.");
  }

  private prefer(n?: Net): Net[] {
    const first = n ?? this.network;
    return [first, ...NETS.filter((x) => x !== first)];
  }

  /** A second 402 means the payment itself was refused (usually: not enough balance). */
  private rejected(res: Response, body: any, paid: { req: Requirement } | null) {
    if (!paid || res.status !== 402) return null;
    const reason = typeof body?.error === "string" ? body.error : (body?.error?.message ?? "rejected");
    return new SiroError("payment_rejected", `Payment refused (${reason}). Check that ${paid.req.chain.vm === "svm" ? this.solanaAddress : this.address} holds at least $${paid.req.usd} ${paid.req.chain.symbol} on ${paid.req.chain.name}.`);
  }

  private async paidFetch(kind: "resource" | "service", what: string, url: string, init: RequestInit, network?: Net) {
    const once = (dayNonce: boolean) =>
      x402fetch(url, init, {
        signer: this.account as any,
        solana: this.solana ?? undefined,
        prefer: this.prefer(network),
        approve: async (req: Requirement) => {
          const count = await this.capCount(req);
          await this.gate({ kind, what, usd: req.usd, network: req.chain.key, detail: `${req.chain.symbol} to ${req.payTo}` }, count?.missing ?? 0, count ? this.capDay!.start : undefined);
          if (count?.next != null && dayNonce) this.planned.set(req, this.dayNonce(req, count.next));
        },
        nonce: (req: Requirement) => this.planned.get(req),
      });
    try {
      const first = await once(true);
      // A server can hold on to a nonce it never settled (a crash between claiming and releasing it), and then the
      // day's next nonce is refused every time. Nothing was charged; ask once more with a random nonce.
      if (first.paid && first.res.status === 402 && this.planned.has(first.paid.req) && /nonce_used|already used/i.test(await first.res.clone().text())) return await once(false);
      return first;
    } catch (e: any) {
      if (e instanceof SiroError) throw e;
      if (e instanceof X402Error) throw new SiroError(e.code, e.message);
      throw new SiroError("network_error", `${new URL(url).host}: ${e?.cause?.message ?? e?.message ?? "request failed"}`);
    }
  }

  // ---- Siro resources ----

  async resources(): Promise<any[]> {
    const j: any = await fetch(`${this.baseUrl}/v1/resources`).then((r) => r.json());
    return j.data ?? [];
  }

  /** This wallet's $SIRO balance on Robinhood Chain, its holder tier and the free data runs left today. */
  async holder(): Promise<{ siro: number; tier: { name: string; discountPct: number; freePerDay: number } | null; freeLeftToday: number; freeTools: string[] }> {
    const r = await fetch(`${this.baseUrl}/api/holder/${this.address}`);
    const j: any = await r.json().catch(() => null);
    if (!r.ok || !j) throw new SiroError(j?.error ?? "holder_unavailable", j?.message ?? "The holder check is unavailable.");
    return j;
  }

  private pass: { value: string; expires: number } | null = null;
  /** A signed one-day holder pass for free runs. It moves no money. */
  private async holderPass() {
    const now = Math.floor(Date.now() / 1000);
    if (this.pass && this.pass.expires - 3600 > now) return this.pass.value;
    const expires = now + PASS_MAX_SECONDS;
    const sig = await this.account.signMessage({ message: passMessage(this.address, expires) });
    this.pass = { value: `${this.address.toLowerCase()}.${expires}.${sig}`, expires };
    return this.pass.value;
  }

  /** A free holder run of one of Siro's own data tools, or null when this wallet has none left (or no tier). */
  async callFree(id: string, input: Record<string, unknown> = {}) {
    const res = await fetch(`${this.baseUrl}/v1/${id}`, { method: "POST", headers: { "content-type": "application/json", "x-siro-pass": await this.holderPass() }, body: JSON.stringify(input) });
    const out: any = await res.json().catch(() => ({}));
    if (res.status === 429 || out?.error?.code === "invalid_pass" || out?.error?.code === "not_free") return null;
    if (!res.ok) throw new SiroError(out?.error?.code ?? "http_error", out?.error?.message ?? `HTTP ${res.status}`);
    return out as { resource: string; result: any; receipt: null; free: { holder: string; tier: string; leftToday: number } };
  }

  /**
   * Runs a Siro resource. A wallet holding $SIRO is quoted its holder price (x-siro-holder), and Siro's own
   * data tools run free while the day's holder allowance lasts; `free: false` always pays.
   */
  /**
   * Reads, from the chain itself, whether the signed transfer behind a failed call was ever used: EIP-3009
   * authorizationState(from, nonce) on the stablecoin. Null on Solana (the transaction was simply never sent).
   */
  async checkNotCharged(p: NotCharged): Promise<OnChainCheck | null> {
    const chain = PAY_CHAINS.find((c) => c.caip === p.network);
    if (!chain || chain.vm !== "evm" || !p.from || !p.nonce) return null;
    const used = (await this.client(chain.key as EvmNet).readContract({ address: p.token as Hex, abi: AUTH_STATE_ABI, functionName: "authorizationState", args: [p.from as Hex, p.nonce as Hex] })) as boolean;
    const until = (p.validBefore ?? 0) * 1000;
    return { chain: chain.name, token: chain.symbol, used, usableUntil: new Date(until).toISOString(), expired: Date.now() > until };
  }

  /**
   * Runs a Siro resource. failTest: the payment is signed and verified, then Siro fails on purpose without running
   * the tool, and the error carries what to check on-chain (this wallet checks it too, in SiroError.detail).
   */
  async call(id: string, input: Record<string, unknown> = {}, o: { network?: Net; free?: boolean; failTest?: boolean } = {}) {
    if (!o.failTest && o.free !== false && FREE_TOOLS.includes(id)) {
      const h = await this.holder().catch(() => null);
      if (h?.tier && h.freeLeftToday > 0) {
        const free = await this.callFree(id, input);
        if (free) return free as { resource: string; result: any; receipt: null; free?: { holder: string; tier: string; leftToday: number } };
      }
    }
    const evm = (o.network ?? this.network) !== "solana";
    const headers: Record<string, string> = { "content-type": "application/json", ...(evm ? { "x-siro-holder": this.address } : {}), ...(o.failTest ? { "x-siro-fail-test": "1" } : {}) };
    const go = () => this.paidFetch("resource", id, `${this.baseUrl}/v1/${id}`, { method: "POST", headers, body: JSON.stringify(input) }, o.network);
    let { res, paid } = await go();
    let out: any = await res.json().catch(() => ({}));
    // The facilitator rotates its Solana fee payers; a quote that named one just rotated out is
    // refused before anything moves. Ask for a fresh quote once.
    if (paid?.req.chain.vm === "svm" && res.status === 402 && /fee_payer/i.test(JSON.stringify(out))) {
      ({ res, paid } = await go());
      out = await res.json().catch(() => ({}));
    }
    const refused = this.rejected(res, out, paid);
    if (refused) throw refused;
    if (!res.ok && out?.notCharged) {
      const onChain = await this.checkNotCharged(out.notCharged).catch(() => null);
      throw new SiroError(out?.error?.code ?? "failed", out?.error?.message ?? `HTTP ${res.status}`, { notCharged: out.notCharged, onChain });
    }
    if (!res.ok) throw new SiroError(out?.error?.code ?? "http_error", out?.error?.message ?? (typeof out?.error === "string" ? out.error : `HTTP ${res.status}`));
    if (paid && out.receipt) this.ledger.record({ at: Date.now(), kind: "resource", what: id, usd: out.receipt.amountUsd, network: paid.req.chain.key, tx: out.receipt.tx, payer: paid.from });
    return out as { resource: string; result: any; receipt: { network: string; asset: string; amountUsd: number; payer: string; tx: string; ms: number; holderDiscountPct?: number; fullPriceUsd?: number } | null; free?: { holder: string; tier: string; leftToday: number } };
  }

  // ---- Third-party x402 services ----

  async discover(query: string, limit = 10) {
    const r = await fetch(`${this.baseUrl}/api/discover?q=${encodeURIComponent(query)}&limit=${limit}`);
    const j: any = await r.json().catch(() => null);
    if (!r.ok) throw new SiroError(j?.error?.code ?? "discovery_failed", j?.error?.message ?? "Discovery is unavailable.");
    return j.services as { url: string; method: string; name: string | null; description: string; priceUsd: number | null; networks: string[]; payable: boolean; input: unknown; outputExample: unknown }[];
  }

  /** Call any x402 URL and pay it if it asks. GET sends `input` as the query string, POST as JSON. */
  async pay(url: string, o: { method?: "GET" | "POST"; input?: Record<string, unknown>; network?: Net } = {}) {
    const method = o.method ?? "GET";
    const qs = method === "GET" && o.input && Object.keys(o.input).length ? new URLSearchParams(Object.entries(o.input).map(([k, v]) => [k, String(v)])).toString() : "";
    const target = qs ? `${url}${url.includes("?") ? "&" : "?"}${qs}` : url;
    const init: RequestInit = method === "GET" ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(o.input ?? {}) };
    const u = new URL(url);
    const { res, paid } = await this.paidFetch("service", `${u.host}${u.pathname}`, target, init, o.network);
    const type = res.headers.get("content-type") ?? "";
    const result = /json/.test(type) ? await res.json().catch(() => null) : /^(image|audio|video)\//.test(type) ? { bytes: (await res.arrayBuffer()).byteLength, contentType: type } : await res.text();
    const refused = this.rejected(res, result, paid);
    if (refused) throw refused;
    if (paid) this.ledger.record({ at: Date.now(), kind: "service", what: `${u.host}${u.pathname}`, usd: res.ok ? paid.req.usd : 0, network: paid.req.chain.key, tx: paid.tx, payer: paid.from });
    if (!res.ok) throw new SiroError(paid ? "payment_failed" : "http_error", `${u.host} answered ${res.status}: ${JSON.stringify(result).slice(0, 300)}`);
    return { status: res.status, result, paid: paid ? { usd: paid.req.usd, network: paid.req.chain.key, tx: paid.tx } : null };
  }

  // ---- Wallet ----

  async balances() {
    const out = Object.fromEntries(NETS.map((n) => [n, null])) as Record<Net, { eth: string; gas: string; stable: string; symbol: string } | null>;
    const sol = this.solanaAddress;
    await Promise.all([
      sol
        ? solanaBalances(this.rpc.solana ?? `${this.baseUrl}/api/solana`, sol).then(
            (b) => void (out.solana = { eth: b.sol, gas: "SOL", stable: b.usdc, symbol: "USDC" }),
            () => {},
          )
        : null,
      ...NETS.filter((n): n is EvmNet => n !== "solana").map(async (n) => {
        try {
          const c = this.client(n);
          const chain = PAY_CHAINS.find((x) => x.key === n)!;
          const [eth, usd] = await Promise.all([c.getBalance({ address: this.address }), c.readContract({ address: chain.stable as Hex, abi: erc20Abi, functionName: "balanceOf", args: [this.address] })]);
          out[n] = { eth: formatUnits(eth, 18), gas: CHAINS[n].nativeCurrency.symbol, stable: formatUnits(usd as bigint, 6), symbol: chain.symbol };
        } catch {
          out[n] = null;
        }
      }),
    ]);
    return out;
  }

  // ---- Swaps ----

  private tokenCache: Partial<Record<SwapNet, Token[]>> = {};
  private async lookup(n: SwapNet, symbol: string) {
    if (!this.tokenCache[n]) {
      const j: any = await fetch(`${this.baseUrl}/api/tokens?network=${n}`)
        .then((r) => r.json())
        .catch(() => null);
      this.tokenCache[n] = j?.tokens ?? TOKENS[n];
    }
    return this.tokenCache[n]!.find((t) => t.symbol.toLowerCase() === symbol.toLowerCase()) ?? null;
  }

  async swapQuote(from: string, to: string, amount: string, network?: Net): Promise<SwapQuote> {
    const n = network ?? (isSwapNet(this.network) ? this.network : "robinhood");
    if (!isSwapNet(n)) throw new SiroError("unsupported_network", "Swaps run on Robinhood Chain or Base. Use --network robinhood or base.");
    // `as any`: shared/ is type-checked against the parent project's copy of viem.
    const c = this.client(n) as any;
    try {
      const [tokenIn, tokenOut] = await Promise.all([resolveToken(n, from, c, (net, s) => this.lookup(net, s)), resolveToken(n, to, c, (net, s) => this.lookup(net, s))]);
      return await quoteSwap({ network: n, tokenIn, tokenOut, amount });
    } catch (e: any) {
      throw new SiroError(e?.code ?? "quote_failed", e?.shortMessage ?? e?.message ?? "No quote.");
    }
  }

  async swap(quote: SwapQuote, o: { slippageBps?: number; step?: (s: string) => void } = {}) {
    if (!quote.amountInUsd) throw new SiroError("no_usd_value", "This swap has no USD value, so the per-swap cap cannot be checked. Not sent.");
    await this.gate({ kind: "swap", what: `${quote.amountIn} ${quote.tokenIn.symbol} → ${quote.tokenOut.symbol}`, usd: quote.amountInUsd, network: quote.network, detail: `about ${quote.amountOut} ${quote.tokenOut.symbol}` });
    const wallet = createWalletClient({ account: this.account, chain: CHAINS[quote.network], transport: http(this.rpc[quote.network]) });
    try {
      const r = await executeSwap({ quote, wallet: wallet as any, client: this.client(quote.network) as any, slippageBps: o.slippageBps, step: o.step });
      this.ledger.record({ at: Date.now(), kind: "swap", what: `${quote.amountIn} ${quote.tokenIn.symbol} → ${quote.tokenOut.symbol}`, usd: 0, network: quote.network, tx: r.tx, payer: this.address });
      return r;
    } catch (e: any) {
      throw new SiroError(e?.code ?? "swap_failed", e?.shortMessage ?? e?.message ?? "Swap failed.");
    }
  }
}

export type { SwapQuote, Token };
