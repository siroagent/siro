// The paid API. Every resource is POST /v1/<id>, and the data tools also take GET; without a payment it answers 402 with a quote
// for every network it can be paid on (USDG on Robinhood Chain; USDC on Solana, Base, Arbitrum, Polygon). The work runs after the facilitator verifies the
// signature and settles only when the work succeeded, so a failed call is never charged.
import { overLimit } from "./ratelimit";
import { clientIp, hashIp } from "./request";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { CATEGORIES, RESOURCES, ROUTER, byId, getPayable, toUnits, type Resource } from "../shared/catalog";
import { bazaarExtension } from "./bazaar";
import { DOOR_UNITS, doorFor, doorInfo, giveBackDoor, openDoor, takeDoor } from "./doors";
import { backupOn } from "./backup";
import { offeredEnv, pausedFail, toolPaused } from "./credit";
import { Fail } from "./fail";
import { failed } from "./failures";
import { premiumReady, SLOW_PAYMENT_SECONDS } from "./premium";
import { resultReceipt, settlementStatements } from "./proof";
import { forgetMessage } from "../shared/privacy";
import { client } from "./onchain";
import { getAddress, type Hex } from "viem";
import { ed25519 } from "@noble/curves/ed25519";
import { base58 } from "@scure/base";
import { giveBackFree, giveBackGrant, holderTier, passSigner, readPass, takeFree, takeGrant } from "./holder";
import { FREE_TOOLS, discounted, grantKind } from "../shared/holder";
import { execute, prepare, routerCheck, routerPick } from "./run";
import { Meter, metered } from "./meter";
import { pickSummary } from "../shared/router";
import { callListing, describeListing } from "./sell";
import { accountInfo, balanceOf, finishCall, refundCall, takeFromBalance, topUp, type Taken } from "./prepaid";
import { checkBurn, makeQuote, openFor, settleBurn } from "./siropay";
import { NETWORK as SIRO_NETWORK, RETRY_SECONDS, decodeProof } from "../shared/siropay";
import { isAddress } from "viem";
import {
  allRequirements,
  evmRequirements,
  chainFor,
  isPayerAddress,
  lockNonce,
  normPayer,
  paymentError,
  paymentRequired,
  paymentResponseHeader,
  pickRequirements,
  readPayment,
  releaseNonce,
  resourceInfo,
  settlePayment,
  treasury,
  verifyPayment,
} from "./x402";

export const v1 = new Hono<{ Bindings: Env }>();

v1.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["content-type", "payment-signature", "x-payment", "x-siro-holder", "x-siro-pass", "x-siro-fail-test", "x-siro-pay", "x-siro-payer", "x-siro-burn", "x-siro-balance"],
    exposeHeaders: ["payment-required", "payment-response"],
  }),
);

const describe = (env: Env, origin: string, networks: string[]) => (r: (typeof RESOURCES)[number]) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  categoryLabel: CATEGORIES[r.category],
  price: r.price,
  currency: "USD",
  summary: r.summary,
  provider: r.provider,
  // Where the work runs: the maker above made the model, this host runs it. "Siro" means Siro's own chain or market reads.
  host: r.via === "replicate" ? "Replicate" : r.via === "gateway" ? "Cloudflare AI Gateway" : r.via === "octio" ? "Octio" : r.provider === "Workers AI" ? "Cloudflare Workers AI" : "Siro",
  // The host that runs it instead while the first one refuses Siro's jobs.
  ...(backupOn(env, r) ? { backupHost: r.backup!.host } : {}),
  method: "POST",
  // Every way to pay for this tool. GET takes the same input as query parameters.
  methods: getPayable(r) ? ["POST", "GET"] : ["POST"],
  url: `${origin}/v1/${r.id}`,
  x402Version: 2,
  // Slow renders are quoted on EVM chains only: a signed Solana transaction expires before they finish.
  networks: r.slow ? networks.filter((n) => n.startsWith("eip155:")) : networks,
  input: r.fields,
  returns: r.returns,
  live: premiumReady(env, r),
});

// The router must run the model it quoted, so it skips paused tools here as it does when quoting.
const runEnv = (env: Env, r: Resource) => (r.id === ROUTER.id ? offeredEnv(env) : env);

const liveNetworks = async (env: Env) => (await allRequirements(env, 1000n)).map((r) => r.network);

v1.get("/resources", async (c) => {
  c.header("Cache-Control", "public, max-age=300");
  const d = describe(await offeredEnv(c.env), new URL(c.req.url).origin, await liveNetworks(c.env));
  // The router is listed last in data, so an agent searching the catalog finds it. It is not a tool of its own but
  // picks one of the language models above, so count stays the number of tools; routers keeps the older shape.
  const router = { ...d(ROUTER), priceFrom: true, router: true };
  const open = await openDoor(c.env);
  const data = RESOURCES.map((r) => (open?.resource === r.id ? { ...d(r), ...doorInfo(open, toUnits(r.price)) } : d(r)));
  return c.json({ data: [...data, router], count: RESOURCES.length, routers: [router] });
});

v1.get("/resources/:id", async (c) => {
  const r = byId(c.req.param("id"));
  if (!r) return c.json({ error: { code: "not_found", message: "No such resource" } }, 404);
  const door = await doorFor(c.env, r.id);
  return c.json({ ...describe(await offeredEnv(c.env), new URL(c.req.url).origin, await liveNetworks(c.env))(r), ...(door ? doorInfo(door, toUnits(r.price)) : {}) });
});

/** Settled payments for one payer. These are public on-chain transfers anyway. */
v1.get("/payments", async (c) => {
  const payer = normPayer((c.req.query("payer") ?? "").trim());
  if (!isPayerAddress(payer)) return c.json({ error: { code: "invalid_payer", message: "payer must be a 0x or Solana address" } }, 400);
  const rows = await c.env.DB.prepare("SELECT resource, network, amount, tx, at FROM settlements WHERE payer = ?1 ORDER BY at DESC LIMIT 200").bind(payer).all();
  return c.json({
    payer,
    data: rows.results.map((r: any) => ({ resource: r.resource, network: r.network, amountUsd: Number(r.amount) / 1e6, tx: r.tx, at: r.at })),
  });
});

const err = (c: any, status: number, code: string, message: string) => c.json({ error: { code, message } }, status);

// Private results: the payer deletes what Siro stored for one of their paid calls. The wallet that paid signs
// forgetMessage(tx); the stored media file is deleted, a team proof is removed, and the row is marked. The payment
// itself (tool, payer, amount, tx and the result's sha256) stays on the public ledger, as it does on-chain.
v1.post("/results/:tx/forget", async (c) => {
  const tx = c.req.param("tx").trim();
  if (!/^(0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{60,100})$/.test(tx)) return err(c, 400, "invalid_tx", "tx must be the transaction hash from the receipt.");
  const body = (await c.req.json().catch(() => ({}))) as { signature?: unknown };
  const sig = typeof body.signature === "string" ? body.signature.trim() : "";
  if (!sig) return err(c, 400, "missing_signature", `Sign the text "${forgetMessage(tx).replace("\n", "\\n")}" with the wallet that paid, and send it as { "signature": "…" }.`);
  const row = await c.env.DB.prepare("SELECT payer, network, media_key AS mediaKey, forgotten_at AS forgottenAt FROM settlements WHERE lower(tx) = lower(?1)")
    .bind(tx)
    .first<{ payer: string; network: string; mediaKey: string | null; forgottenAt: number | null }>();
  if (!row) return err(c, 404, "not_found", "No paid call with this transaction hash.");
  const message = forgetMessage(tx);
  let ok = false;
  if (row.network.startsWith("eip155:")) {
    ok = /^0x[0-9a-fA-F]+$/.test(sig) && (await client(c.env, "robinhood").verifyMessage({ address: getAddress(row.payer), message, signature: sig as Hex }).catch(() => false));
  } else {
    try {
      ok = ed25519.verify(base58.decode(sig), new TextEncoder().encode(message), base58.decode(row.payer));
    } catch {
      ok = false;
    }
  }
  if (!ok) return err(c, 403, "not_payer", "The signature is not from the wallet that paid for this call.");
  if (row.forgottenAt) return c.json({ tx, forgotten: true, at: row.forgottenAt, media: "already deleted" });
  if (row.mediaKey && c.env.MEDIA) await c.env.MEDIA.delete(row.mediaKey);
  const at = Math.floor(Date.now() / 1000);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE settlements SET media_key = NULL, forgotten_at = ?1 WHERE lower(tx) = lower(?2)").bind(at, tx),
    c.env.DB.prepare("DELETE FROM proofs WHERE lower(tx) = lower(?1)").bind(tx),
  ]);
  return c.json({ tx, forgotten: true, at, media: row.mediaKey ? "deleted" : "none stored", kept: "The payment row and the result's sha256 stay on the public ledger." });
});

// Seller listings (Sell a tool): paid to the seller's own address, settled only on a result.
v1.get("/s/:id", describeListing);
v1.post("/s/:id", callListing);

// Prepaid balance for robot accounts (worker/prepaid.ts).
v1.post("/prepaid", async (c) => {
  // Each claim reads the chain before the signature can be checked.
  if ((await overLimit(c.env.DB, `prepaid:${await hashIp(clientIp(c), c.env.IP_SALT)}`, 60, 3600)).limited) return err(c, 429, "rate_limited", "Too many top-up requests from here this hour. Try again later.");
  try {
    return c.json(await topUp(c.env, await c.req.json().catch(() => null)));
  } catch (e) {
    if (e instanceof Fail) return err(c, e.status, e.code, e.message);
    throw e;
  }
});
v1.get("/prepaid/:account", async (c) => {
  c.header("Cache-Control", "no-store");
  try {
    return c.json(await accountInfo(c.env, c.req.param("account")));
  } catch (e) {
    if (e instanceof Fail) return err(c, e.status, e.code, e.message);
    throw e;
  }
});

v1.post("/:id", async (c) => {
  const r = byId(c.req.param("id"));
  if (!r) return err(c, 404, "not_found", `No resource ${c.req.param("id")}. See GET /v1/resources.`);
  if (Number(c.req.header("content-length") ?? 0) > 200_000) return err(c, 413, "body_too_large", "Body is larger than 200 KB.");
  // A balance call signs the exact body text, so it is read as text before it is parsed.
  if (c.req.header("x-siro-balance")) await c.req.text();
  return runTool(c, r, () =>
    c.req.json().catch(() => {
      throw new Fail(400, "invalid_json", "Body must be JSON.");
    }),
  );
});

/** Quote, verify, run, settle: the same path whether the input came in a JSON body or a query string. */
async function runTool(c: Context<{ Bindings: Env }>, r: Resource, readInput: () => Promise<unknown>) {
  // Input is checked before any payment is verified, so a bad request is never charged. Without a
  // payment the answer is always the 402 quote (crawlers and directories probe with empty bodies);
  // the input problem rides along as a hint.
  let input: Record<string, unknown> | undefined;
  let inputError: Fail | undefined;
  try {
    input = prepare(r, await readInput());
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    inputError = e;
  }
  const paying = !!(c.req.header("payment-signature") ?? c.req.header("x-payment"));
  if (inputError && (paying || !treasury(c.env) || c.req.header("x-dev-free") === "1")) return err(c, inputError.status, inputError.code, inputError.message);

  // Local development only: run without paying when DEV_FREE=1 is set in .dev.vars and the request is to localhost.
  if (c.env.DEV_FREE === "1" && new URL(c.req.url).hostname === "localhost" && c.req.header("x-dev-free") === "1") {
    try {
      return c.json({ resource: r.id, result: await execute(c.env, r, input!), receipt: null });
    } catch (e) {
      if (e instanceof Fail) return err(c, e.status, e.code, e.message);
      throw e;
    }
  }
  if (!treasury(c.env)) return err(c, 503, "payments_not_configured", "Payments are not switched on yet.");
  if (!premiumReady(c.env, r)) return err(c, 503, "not_live", `${r.name} is listed but not switched on yet. Nothing was charged.`);
  // Out of credit at the model host: say so before anything is signed, or before a signed payment is used.
  if (await toolPaused(c.env, r)) {
    const p = pausedFail(r);
    return err(c, p.status, p.code, p.message);
  }

  // A signed pass runs a call free in two cases: the wallet has free runs Siro granted it (any tool, counted per
  // kind), or it is a $SIRO holder calling one of Siro's own data tools (a few a day).
  const passHeader = c.req.header("x-siro-pass");
  if (passHeader && !paying) {
    if (inputError) return err(c, inputError.status, inputError.code, inputError.message);
    let signer;
    try {
      signer = await passSigner(c.env, passHeader);
    } catch (e) {
      return err(c, 403, "invalid_pass", (e as Error).message);
    }
    const kind = grantKind(r.category);
    const grantRuns = await takeGrant(c.env, signer, kind);
    if (grantRuns !== null) {
      try {
        if (r.id === ROUTER.id) routerCheck(input!);
        const result = await execute(await runEnv(c.env, r), r, input!);
        console.log(JSON.stringify({ event: "grant_run", resource: r.id, kind, left: grantRuns }));
        return c.json({ resource: r.id, result, receipt: null, free: { grant: signer, kind, left: grantRuns, leftToday: grantRuns } });
      } catch (e) {
        await giveBackGrant(c.env, signer, kind);
        if (e instanceof Fail) return err(c, e.status, e.code, e.message);
        throw e;
      }
    }
    if (!FREE_TOOLS.includes(r.id)) return err(c, 403, "not_free", `${r.name} is not one of the free holder tools (${FREE_TOOLS.join(", ")}), and this wallet has no free ${kind} runs from Siro. Pay for it as usual; holders get their discount.`);
    let pass;
    try {
      pass = await readPass(c.env, passHeader, signer);
    } catch (e) {
      return err(c, 403, "invalid_pass", (e as Error).message);
    }
    const left = await takeFree(c.env, pass.address, pass.tier.freePerDay);
    if (left === null) return err(c, 429, "free_used", `Today's ${pass.tier.freePerDay} free calls are used. Pay for this call (at the holder price), or wait until 00:00 UTC.`);
    try {
      const result = await execute(c.env, r, input!);
      return c.json({ resource: r.id, result, receipt: null, free: { holder: pass.address, tier: pass.tier.name, leftToday: left } });
    } catch (e) {
      await giveBackFree(c.env, pass.address);
      if (e instanceof Fail) return err(c, e.status, e.code, e.message);
      throw e;
    }
  }

  // A burned $SIRO proof pays for the call instead of a stablecoin signature (worker/siropay.ts).
  const burnHeader = c.req.header("x-siro-burn");
  if (burnHeader && !paying) return runBurn(c, r, input, inputError, burnHeader);

  // A signed call from a robot's prepaid balance (worker/prepaid.ts).
  const balanceHeader = c.req.header("x-siro-balance");
  if (balanceHeader && !paying && c.req.method === "POST") return runBalance(c, r, input, inputError, balanceHeader);

  // A wallet holding $SIRO gets its tier's discount. The quote is made for the address in x-siro-holder, and the
  // payment must then come from that same address, so the discount follows the coins on Robinhood Chain.
  // The open door's price is below every holder price, so the two never stack.
  const door = await doorFor(c.env, r.id);
  const holder = door ? null : await holderTier(c.env, c.req.header("x-siro-holder"));
  // The router is priced at the model it picks, which the quote names; an input the pick refuses is an input error.
  let picked: ReturnType<typeof pickSummary> | null = null;
  if (r.id === ROUTER.id && input && !inputError) {
    try {
      picked = pickSummary(routerPick(await offeredEnv(c.env), input));
      routerCheck(input);
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      inputError = e;
      if (paying) return err(c, e.status, e.code, e.message);
    }
  }
  const full = picked ? toUnits(String(picked.priceUsd)) : toUnits(r.price);
  const amount = door ? DOOR_UNITS : holder ? discounted(full, holder.tier.discountPct) : full;
  // A signed Solana transaction expires in about a minute, so slow renders are offered on EVM chains only.
  // A holder price is offered on EVM chains only, where the payer is the holder address itself.
  const evmOnly = r.slow || !!holder;
  const payment = readPayment(c);
  const reqs = evmOnly ? evmRequirements(c.env, amount, r.slow ? SLOW_PAYMENT_SECONDS : undefined) : await allRequirements(c.env, amount, payment === null ? c.executionCtx : undefined);
  const description = `${r.name}: ${r.summary}`;
  const ctx = { resource: resourceInfo(c, description, r), extensions: { bazaar: bazaarExtension(r) } };
  const holderInfo = holder ? { holder: { address: holder.address, siro: Math.floor(holder.siro), tier: holder.tier.name, discountPct: holder.tier.discountPct, fullPriceUsd: Number(full) / 1e6, priceUsd: Number(amount) / 1e6 } } : {};
  // Asked with x-siro-pay: siro, the 402 also carries a $SIRO burn quote (or why there is none) under siro.burn.
  // The accepts list stays the standard x402 one, so other clients and the Bazaar see nothing new.
  const siro = payment === null && (c.req.header("x-siro-pay") === "siro" || c.req.query("pay") === "siro") ? { siro: { burn: await siroOffer(c, r, full, !!door, inputError) } } : {};
  if (payment === null) return paymentRequired(c, reqs, description, r, { extensions: ctx.extensions, ...siro, ...holderInfo, ...(door ? doorInfo(door, full) : {}), ...(picked ? { picked } : {}), ...(inputError ? { inputError: { code: inputError.code, message: inputError.message } } : {}) });
  if (payment === "bad") return paymentError(c, "invalid_payment", "PAYMENT-SIGNATURE could not be read");
  const req = pickRequirements(payment, reqs);
  if (typeof req === "string") return paymentError(c, "invalid_payment", req);

  if (!(await lockNonce(c.env.DB, payment))) return paymentError(c, "nonce_used", "This payment authorization was already used. Sign a new one.");
  const verified = await verifyPayment(c.env, payment, req, ctx);
  if (!verified.ok) {
    await releaseNonce(c.env.DB, payment);
    return paymentError(c, verified.code, verified.message);
  }
  if (holder && verified.payer.toLowerCase() !== holder.address.toLowerCase()) {
    await releaseNonce(c.env.DB, payment);
    return paymentError(c, "holder_mismatch", "The holder price is for payments from the $SIRO wallet itself. Pay from that wallet, or leave out x-siro-holder to pay the full price.");
  }

  // Fail test (x-siro-fail-test: 1): the payment is signed and verified like any other, then the call fails on purpose
  // instead of running the tool. Nothing settles, and the answer carries what the payer can check on-chain to see
  // that no money moved. This is how "a failed call is never charged" can be tested from outside.
  if (c.req.header("x-siro-fail-test") === "1") {
    await releaseNonce(c.env.DB, payment);
    return c.json({
      error: { code: "test_failure", message: "Failed on purpose (x-siro-fail-test). Your payment was verified, then the tool was not run and nothing was settled. You were not charged." },
      notCharged: await failed(c.env, { resource: r.id, kind: "test", code: "test_failure", payment, req, payer: verified.payer }),
    }, 502);
  }

  if (door && !(await takeDoor(c.env, door.day))) {
    await releaseNonce(c.env.DB, payment);
    return paymentError(c, "door_closed", `Today's calls at the door price are used up. ${r.name} is back to its normal price; ask for a new quote. You were not charged.`);
  }

  const started = Date.now();
  const meter = new Meter();
  let result: unknown;
  try {
    result = await execute(metered(await runEnv(c.env, r), meter), r, input!);
  } catch (e) {
    await releaseNonce(c.env.DB, payment);
    if (door) await giveBackDoor(c.env, door.day);
    if (e instanceof Fail) return c.json({ error: { code: e.code, message: e.message }, notCharged: await failed(c.env, { resource: r.id, kind: "error", code: e.code, payment, req, payer: verified.payer }) }, e.status);
    console.error(JSON.stringify({ event: "execute_crashed", resource: r.id, err: String((e as any)?.stack ?? e).slice(0, 500) }));
    return c.json({ error: { code: "resource_failed", message: "Something broke while running this resource. You were not charged." }, notCharged: await failed(c.env, { resource: r.id, kind: "crash", code: "resource_failed", payment, req, payer: verified.payer }) }, 502);
  }
  const ms = Date.now() - started;

  const settled = await settlePayment(c.env, payment, req, ctx);
  // A transfer that was broadcast but not yet confirmed is on its way to the treasury. Holding the result back
  // would charge without delivering, so the result goes out with the receipt marked pending.
  const pending = !settled.ok && settled.code === "settle_unconfirmed" && !!settled.tx;
  if (!settled.ok) {
    console.error(JSON.stringify({ event: "settle_failed", resource: r.id, code: settled.code, message: settled.message, tx: settled.tx }));
    if (!pending) {
      if (door) await giveBackDoor(c.env, door.day);
      if (settled.code !== "settle_failed") return paymentError(c, settled.code, `Payment did not settle: ${settled.message}`);
      // The transfer did not go through: nothing moved, the nonce is released, and the failure is public.
      await releaseNonce(c.env.DB, payment);
      const notCharged = await failed(c.env, { resource: r.id, kind: "settle", code: settled.code, payment, req, payer: verified.payer });
      return c.json({ x402Version: 2, error: `Payment did not settle: ${settled.message}`, code: settled.code, accepts: [], notCharged }, 402);
    }
  }
  const tx = settled.ok ? settled.tx : settled.tx!;
  const payer = settled.ok ? settled.payer : verified.payer;

  const rr = await resultReceipt(result);
  await c.env.DB.batch(settlementStatements(c.env.DB, { resource: r.id, network: req.network, payer, amount: Number(amount), tx, ms, pending, cost: meter.units() }, rr))
    .catch((e) => console.error(JSON.stringify({ event: "settlement_log_failed", err: String(e) })));

  paymentResponseHeader(c, { tx, payer }, req.network);
  const chain = chainFor(req.network);
  return c.json({
    resource: r.id,
    result,
    receipt: { network: req.network, asset: chain.symbol, amountUsd: Number(amount) / 1e6, payer, tx, ms, resultSha256: rr.sha, ...(picked ? { model: picked.model } : {}), ...(holder ? { holderDiscountPct: holder.tier.discountPct, fullPriceUsd: Number(full) / 1e6 } : {}), ...(door ? { door: door.day, fullPriceUsd: Number(full) / 1e6 } : {}), ...(pending ? { status: "pending" } : {}) },
  });
}

/** The $SIRO quote for a 402: at the tool's full price (no holder discount, no door), or why there is none. */
async function siroOffer(c: Context<{ Bindings: Env }>, r: Resource, full: bigint, door: boolean, inputError: Fail | undefined) {
  if (inputError) return { off: "input_error", message: "Fix the input first; no $SIRO quote is given for a call that would be refused." };
  if (door) return { off: "door", message: "This tool is behind today's door price, payable in USDG or USDC." };
  const raw = (c.req.header("x-siro-payer") ?? "").trim();
  const payer = isAddress(raw) ? raw.toLowerCase() : null;
  const closed = await openFor(c.env, payer, Number(full) / 1e6);
  // Each quote reads the chain and writes a row, and asking costs nothing.
  if (!closed && (await overLimit(c.env.DB, `siroquote:${await hashIp(clientIp(c), c.env.IP_SALT)}`, 120, 3600)).limited) return { off: "rate_limited", message: "Too many $SIRO quotes from here this hour. Pay in USDG or USDC, or try again later." };
  return closed ?? (await makeQuote(c.env, r, full, payer!));
}

/** A call paid by a $SIRO burn. A failed call keeps the burn for a retry of the same tool. */
async function runBurn(c: Context<{ Bindings: Env }>, r: Resource, input: Record<string, unknown> | undefined, inputError: Fail | undefined, raw: string) {
  if (inputError) return err(c, inputError.status, inputError.code, inputError.message);
  const proof = decodeProof(raw);
  if (!proof) return err(c, 400, "invalid_burn", "x-siro-burn must be base64 JSON { quote, tx, signature }.");
  const checked = await checkBurn(c.env, r, proof);
  if (!checked.ok) return err(c, checked.status, checked.code, checked.message);
  const q = checked.quote;
  const started = Date.now();
  const meter = new Meter();
  let result: unknown;
  try {
    result = await execute(metered(await runEnv(c.env, r), meter), r, input!);
  } catch (e) {
    await settleBurn(c.env, q.id, false);
    const kept = { burnKept: { quote: q.id, tx: proof.tx, retryUntil: q.expires + RETRY_SECONDS, message: "Your burn is kept for this tool: send the same call with the same x-siro-burn header again, and nothing more is burned." } };
    if (e instanceof Fail) return c.json({ error: { code: e.code, message: e.message.replace(/ ?You were not charged\.?/, "") }, ...kept }, e.status);
    console.error(JSON.stringify({ event: "execute_crashed", resource: r.id, err: String((e as any)?.stack ?? e).slice(0, 500) }));
    return c.json({ error: { code: "resource_failed", message: "Something broke while running this resource." }, ...kept }, 502);
  }
  await settleBurn(c.env, q.id, true);
  const ms = Date.now() - started;
  const rr = await resultReceipt(result);
  await c.env.DB.batch(settlementStatements(c.env.DB, { resource: r.id, network: SIRO_NETWORK, payer: checked.payer, amount: q.usd, tx: proof.tx, ms, cost: meter.units(), asset: "SIRO", siroWei: q.siro_wei }, rr))
    .catch((e) => console.error(JSON.stringify({ event: "settlement_log_failed", err: String(e) })));
  return c.json({
    resource: r.id,
    result,
    receipt: { network: SIRO_NETWORK, asset: "SIRO", amountUsd: q.usd / 1e6, siro: (Number(BigInt(q.siro_wei)) / 1e18).toString(), burned: true, payer: checked.payer, tx: proof.tx, ms, resultSha256: rr.sha },
  });
}

/** A call paid from a prepaid balance. A failed call puts the price back. */
async function runBalance(c: Context<{ Bindings: Env }>, r: Resource, input: Record<string, unknown> | undefined, inputError: Fail | undefined, header: string) {
  if (inputError) return err(c, inputError.status, inputError.code, inputError.message);
  let taken: Taken;
  try {
    taken = await takeFromBalance(c.env, r, header, await c.req.text());
  } catch (e) {
    if (e instanceof Fail) return err(c, e.status, e.code, e.message);
    throw e;
  }
  const started = Date.now();
  const meter = new Meter();
  let result: unknown;
  try {
    result = await execute(metered(await runEnv(c.env, r), meter), r, input!);
  } catch (e) {
    await refundCall(c.env, taken.id);
    const back = { refunded: { account: taken.account, usd: taken.amount / 1e6, message: "The price is back in the balance. Sign a new call with a new nonce to try again." } };
    if (e instanceof Fail) return c.json({ error: { code: e.code, message: e.message }, ...back }, e.status);
    console.error(JSON.stringify({ event: "execute_crashed", resource: r.id, err: String((e as any)?.stack ?? e).slice(0, 500) }));
    return c.json({ error: { code: "resource_failed", message: "Something broke while running this resource." }, ...back }, 502);
  }
  const ms = Date.now() - started;
  const rr = await resultReceipt(result);
  // If this write is lost the call stays "running" and the cron refunds it: the robot never pays twice.
  await finishCall(c.env, taken.id, { ms, cost: meter.units(), resultSha: rr.sha }).catch((e) => console.error(JSON.stringify({ event: "prepaid_log_failed", err: String(e) })));
  const left = await balanceOf(c.env, taken.account).catch(() => null);
  return c.json({ resource: r.id, result, receipt: { prepaid: true, account: taken.account, amountUsd: taken.amount / 1e6, balanceUsd: left === null ? null : left / 1e6, ms, resultSha256: rr.sha } });
}

// GET quotes every tool, so scanners that probe with GET see a paid resource. The data tools can also be paid over
// GET, with their input in the query string, for x402 clients that cannot send a body. Prompts and links stay out
// of URLs, where logs keep them, so every other tool takes its payment over POST. HEAD lands here too and is never
// charged, because its answer has no body.
v1.get("/:id", async (c) => {
  // A browser or proxy may keep a GET answer; a quote goes stale and a paid result belongs to its payer.
  c.header("Cache-Control", "no-store");
  const r = byId(c.req.param("id"));
  if (!r) return err(c, 404, "not_found", `No resource ${c.req.param("id")}. See GET /v1/resources.`);
  if (c.req.method === "GET" && getPayable(r)) return runTool(c, r, async () => c.req.query());
  if (c.req.header("payment-signature") ?? c.req.header("x-payment")) {
    c.header("Allow", "POST");
    return err(c, 405, "use_post", `Send the paid call as POST /v1/${r.id} with a JSON body. Nothing was charged.`);
  }
  if (!treasury(c.env)) return err(c, 503, "payments_not_configured", "Payments are not switched on yet.");
  if (await toolPaused(c.env, r)) {
    const p = pausedFail(r);
    return err(c, p.status, p.code, p.message);
  }
  const door = await doorFor(c.env, r.id);
  const amount = door ? DOOR_UNITS : toUnits(r.price);
  const reqs = r.slow ? evmRequirements(c.env, amount, SLOW_PAYMENT_SECONDS) : await allRequirements(c.env, amount, c.executionCtx);
  return paymentRequired(c, reqs, `${r.name}: ${r.summary}`, r, { extensions: { bazaar: bazaarExtension(r) }, ...(door ? doorInfo(door, toUnits(r.price)) : {}) });
});
