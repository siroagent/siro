// The rewards call-out while claims are open: a strip under the home hero, and a dialog shown once per browser
// on the first page a visitor opens. Both stop by themselves when claims close (shared/rewards.ts).
import { CLAIMS_CLOSE, REWARD_WALLETS, type Rewards } from "../../shared/rewards";
import "../lib/walletpick.css";
import "./promo.css";

const SEEN = "siro-rewards-seen";
const open = () => Date.now() < Date.parse(CLAIMS_CLOSE);
const CLOSE = "25 December, 23:59 UTC";

async function claimed(): Promise<number | null> {
  try {
    const d = (await (await fetch("/api/rewards")).json()) as Rewards;
    return d.wallets.filter((w) => w.claimedAt).length;
  } catch {
    return null;
  }
}

function strip(hero: Element) {
  const a = document.createElement("a");
  a.className = "rwp";
  a.href = "/rewards";
  a.innerHTML = `<span class="rwp__in">
  <span class="rwp__amt"><b>1,000,000 $SIRO</b> for each of ${REWARD_WALLETS.length} wallets</span>
  <span class="rwp__txt">Paid for a Siro tool from a new wallet? Claim with one signature. <span class="rwp__left" data-rwp-left>Closes ${CLOSE}.</span></span>
  <span class="key key--ink rwp__key">Claim reward <span aria-hidden="true">→</span></span>
</span>`;
  const h1 = hero.querySelector("h1");
  if (h1) {
    a.classList.add("rwp--card");
    h1.after(a);
  } else hero.after(a);
  void claimed().then((n) => {
    const el = a.querySelector("[data-rwp-left]");
    if (el && n !== null) el.textContent = `${n} of ${REWARD_WALLETS.length} claimed. Closes ${CLOSE}.`;
  });
}

function dialog() {
  const dlg = document.createElement("dialog");
  dlg.className = "wpick rwd";
  dlg.setAttribute("aria-labelledby", "rwd-h");
  dlg.innerHTML = `<div class="wpick__head"><h2 id="rwd-h">New-wallet rewards are open</h2><button class="wpick__x" type="button" data-close aria-label="Close">×</button></div>
<div class="rwd__body">
  <p class="rwd__big"><span class="rwd__shine">1,000,000 $SIRO</span> for each of the first ${REWARD_WALLETS.length} outside wallets that paid for a Siro tool.</p>
  <p class="rwd__p">Claim with one signature from the wallet that paid. No transfer, no approval, no gas. Claims close ${CLOSE}; what is left is burned.</p>
  <div class="rwd__keys"><a class="key key--ink" href="/rewards">See the 15 wallets</a><button class="key" type="button" data-close>Not now</button></div>
</div>`;
  document.body.append(dlg);
  dlg.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t === dlg || t.closest("[data-close]")) dlg.close();
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

export function rewardsPromo(page: string) {
  if (!open()) return;
  const hero = page === "home" ? document.querySelector("section.hero") : null;
  if (hero) strip(hero);
  if (page === "rewards" || page === "404") return;
  try {
    if (localStorage.getItem(SEEN)) return;
    localStorage.setItem(SEEN, "1");
  } catch {
    return;
  }
  setTimeout(() => {
    if (!document.querySelector("dialog[open]")) dialog();
  }, 1200);
}
