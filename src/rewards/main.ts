import { toHex } from "viem";
import { mountShell } from "../shell";
import { connect } from "../lib/pay";
import { pickWallet } from "../lib/walletpick";
import { claimMessage, type Rewards } from "../../shared/rewards";
import "../shipped/shipped.css";
import "../siro/siro.css";
import "./rewards.css";

mountShell("rewards");

const $ = <T extends Element>(s: string) => document.querySelector(s) as T;
const EXPLORER = "https://robinhoodchain.blockscout.com/tx/";
const when = (iso: string) => iso.slice(0, 16).replace("T", " ");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
let mine = "";

function cell(t: string, cls = "") {
  const td = document.createElement("td");
  td.textContent = t;
  if (cls) td.className = cls;
  return td;
}
function link(href: string, t: string) {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = t;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
function status(t: string, kind: "" | "ok" | "no" = "") {
  const el = $<HTMLElement>("[data-status]");
  el.textContent = t;
  el.className = `rw__status${kind ? ` rw__status--${kind}` : ""}`;
}

async function load() {
  try {
    const res = await fetch("/api/rewards");
    if (!res.ok) throw new Error(String(res.status));
    const d = (await res.json()) as Rewards;
    const claimed = d.wallets.filter((w) => w.claimedAt).length;
    const sent = d.wallets.filter((w) => w.tx).length;
    $<HTMLElement>("[data-count]").textContent = `${claimed} of 15 claimed, ${sent} sent.${d.open ? "" : " Claims are closed."}`;
    const body = $<HTMLTableElement>("[data-rows]").tBodies[0];
    body.replaceChildren(
      ...d.wallets.map((w, i) => {
        const tr = document.createElement("tr");
        if (w.address === mine) tr.className = "rw__mine";
        const sentTd = cell("");
        if (w.tx) sentTd.append(link(EXPLORER + w.tx, `1,000,000 $SIRO · ${short(w.tx)}`));
        else sentTd.append(Object.assign(document.createElement("span"), { className: "rw__wait", textContent: w.claimedAt ? "Being sent" : d.open ? "Not claimed yet" : "Not claimed, burned" }));
        const addr = cell("", "mono");
        addr.title = w.address;
        addr.append(Object.assign(document.createElement("span"), { className: "rw__full", textContent: w.address }), Object.assign(document.createElement("span"), { className: "rw__short", textContent: short(w.address) }));
        tr.append(cell(String(i + 1), "mono"), addr, cell(w.claimedAt ? when(w.claimedAt) : "", "mono"), sentTd);
        return tr;
      }),
    );
    $<HTMLTableElement>("[data-rows]").hidden = false;
    const btn = $<HTMLButtonElement>("[data-claim]");
    btn.disabled = !d.open;
    if (!d.open) status("Claims are closed.");
    if (d.burnTx) {
      const p = $<HTMLElement>("[data-burn]");
      p.replaceChildren("Unclaimed rewards burned: ", link(EXPLORER + d.burnTx, short(d.burnTx)));
      p.hidden = false;
    }
    return d;
  } catch {
    $<HTMLElement>("[data-count]").textContent = "Could not read the list. It is also at /api/rewards.";
    return null;
  }
}

async function claim() {
  const btn = $<HTMLButtonElement>("[data-claim]");
  btn.disabled = true;
  try {
    const pick = await pickWallet("Signs one message to claim 1,000,000 $SIRO. Nothing is sent or approved, and there is no gas.");
    if (pick === null) return status("");
    const w = await connect(pick);
    const address = w.address.toLowerCase();
    mine = address;
    const list = await load();
    if (list && !list.wallets.some((x) => x.address === address)) return status(`${short(address)} is not one of the 15 wallets. If you paid Siro from another wallet, connect that one.`, "no");
    const row = list?.wallets.find((x) => x.address === address);
    if (row?.claimedAt) return status(row.tx ? "Already claimed and sent. The transfer is in the list." : "Already claimed. The $SIRO is on its way.", "ok");
    status("Check your wallet: it shows the message to sign.");
    $<HTMLElement>("[data-msg]").textContent = claimMessage(address);
    const signature = (await w.provider.request({ method: "personal_sign", params: [toHex(claimMessage(address)), w.address] })) as string;
    const res = await fetch("/api/rewards/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, signature }) });
    const j = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) return status(j.message ?? "The claim did not go through. Try again.", "no");
    status("Claimed. 1,000,000 $SIRO will be sent to this address on Robinhood Chain, usually within a day.", "ok");
    await load();
  } catch (e: any) {
    status(e?.code === 4001 ? "Signing was cancelled. Nothing was claimed." : String(e?.message ?? e).slice(0, 200), "no");
  } finally {
    btn.disabled = false;
  }
}

$<HTMLButtonElement>("[data-claim]").addEventListener("click", claim);
load();
