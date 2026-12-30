// The wallet picker. Every browser wallet that announces itself (EIP-6963) is listed with its own name and
// icon, so the visitor chooses which one connects or pays instead of Siro guessing. Resolves to the chosen
// wallet, `undefined` for a page wallet that does not announce itself, or null when closed.
// A phone browser holds no wallet, so there it offers to open the page inside a wallet app instead.
// Every list ends with WalletConnect, for wallets that are neither in this browser nor able to open the page.
import { injectedWallets, pageWallet } from "./pay";
import { codeLinks, isPhone, rememberApp, walletAppLinks } from "./phone";
import "./walletpick.css";

type Wallet = ReturnType<typeof injectedWallets>[number];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const iconOk = (s: string) => /^data:image\/(svg\+xml|png|jpeg|webp|gif)[;,]/.test(s);

/** True when this browser holds a wallet of its own. Without one, WalletConnect or a wallet app can still connect. */
export const hasWallet = () => injectedWallets().length > 0 || !!pageWallet();

const WC_ROW = `<li><button class="wpick__wallet" type="button" data-wc>WalletConnect</button></li>`;

let open: Promise<Wallet | undefined | null> | null = null;

/** Turns the open picker into the WalletConnect step: a QR code on a computer, wallet apps on a phone. */
async function walletConnect(dlg: HTMLDialogElement, body: HTMLElement, done: (w: Wallet) => void) {
  dlg.querySelector("#wpick-title")!.textContent = "WalletConnect";
  const wait = (text: string) => {
    body.innerHTML = `<p class="wpick__none" role="status" tabindex="-1">${text}</p>`;
    body.querySelector<HTMLElement>("p")!.focus();
  };
  const retry = (why: string) => {
    if (!dlg.open) return;
    body.innerHTML = `<p class="wpick__why" role="alert">${esc(why)}</p><ul class="wpick__list"><li><button class="wpick__wallet" type="button" data-again>Try again</button></li></ul>`;
    body.querySelector<HTMLElement>("[data-again]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void walletConnect(dlg, body, done);
    });
    body.querySelector<HTMLElement>("[data-again]")!.focus();
  };
  wait("Getting a connection code.");
  try {
    const [wc, { renderSVG }] = await Promise.all([import("./wc"), import("uqr")]);
    const old = await wc.resume();
    if (!dlg.open) return;
    if (old) {
      const another = await new Promise<boolean>((ok) => {
        body.innerHTML = `<p class="wpick__why">Still connected from before.</p><ul class="wpick__list"><li><button class="wpick__wallet" type="button" data-old>Continue with ${esc(old.info.name)}</button></li><li><button class="wpick__wallet" type="button" data-new>Connect another wallet</button></li></ul>`;
        body.querySelectorAll<HTMLElement>("button").forEach((b) =>
          b.addEventListener("click", (e) => {
            e.stopPropagation();
            ok(b.dataset.new !== undefined);
          }),
        );
        body.querySelector<HTMLElement>("[data-old]")!.focus();
      });
      if (!another) return done(old);
      wait("Getting a connection code.");
      await wc.forget();
    }
    const w = await wc.pair((uri) => {
      if (!dlg.open) return;
      const phone = isPhone();
      body.innerHTML = phone
        ? `<p class="wpick__why">Pick your wallet, approve the connection there, then come back to this page.</p>
<ul class="wpick__list wpick__list--apps">${codeLinks(uri)
            .map((l) => `<li><a class="wpick__wallet" href="${esc(l.href)}" data-app="${esc(l.app)}">${l.name}</a></li>`)
            .join("")}<li><button class="wpick__wallet" type="button" data-code>Copy connection code</button></li></ul>`
        : `<p class="wpick__why">Scan with your phone's wallet, then approve the connection there.</p>
<div class="wpick__qr" role="img" aria-label="WalletConnect QR code">${renderSVG(uri, { border: 2 })}</div>
<ul class="wpick__list"><li><button class="wpick__wallet" type="button" data-code>Copy connection code</button></li></ul>`;
      body.insertAdjacentHTML("beforeend", `<p class="wpick__note" role="status" data-note>Waiting for your wallet. The code works once and for five minutes. Which networks you can pay on depends on the wallet.</p>`);
      body.querySelectorAll<HTMLElement>("[data-app]").forEach((a) => a.addEventListener("click", () => rememberApp(a.textContent!, a.dataset.app!)));
      if (!phone) rememberApp("", "");
      const copy = body.querySelector<HTMLElement>("[data-code]")!;
      copy.addEventListener("click", (e) => {
        e.stopPropagation();
        const note = body.querySelector<HTMLElement>("[data-note]")!;
        navigator.clipboard.writeText(uri).then(
          () => (note.textContent = "Code copied. Paste it into WalletConnect inside your wallet."),
          () => (note.textContent = "Copying is blocked in this browser. Use the wallets or the QR code above."),
        );
      });
      body.querySelector<HTMLElement>(".wpick__wallet")!.focus();
    });
    done(w);
  } catch (e) {
    const m = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
    retry(/reject|declin/i.test(m) ? "The wallet declined the connection." : /expire/i.test(m) ? "The code expired before a wallet approved it." : `WalletConnect did not start: ${m.replace(/\.$/, "")}.`);
  }
}

/** Opens the picker. `purpose` is the line under the title, e.g. "Pays $0.02 on Robinhood Chain." */
export function pickWallet(purpose: string): Promise<Wallet | undefined | null> {
  if (open) return open;
  const wallets = injectedWallets();
  const legacy = !wallets.length && !!pageWallet();
  const app = isPhone() && !hasWallet();
  const back = document.activeElement as HTMLElement | null;

  const dlg = document.createElement("dialog");
  dlg.className = "wpick";
  dlg.setAttribute("aria-labelledby", "wpick-title");
  const rows = wallets
    .map(
      (w, i) => `<li><button class="wpick__wallet" type="button" data-i="${i}">
  ${iconOk(w.info.icon) ? `<img src="${esc(w.info.icon)}" alt="" width="28" height="28">` : '<span class="wpick__blank" aria-hidden="true"></span>'}
  <span>${esc(w.info.name)}</span></button></li>`,
    )
    .join("");
  dlg.innerHTML = `<div class="wpick__head">
  <h2 id="wpick-title">${app ? "Open in a wallet app" : "Choose a wallet"}</h2>
  <button class="wpick__x" type="button" data-close aria-label="Close">×</button>
</div>
<div data-body><p class="wpick__why">${app ? "This browser can't reach the wallet on your phone. Open this page inside your wallet's app and connect there, or press More wallets to connect one and stay here." : esc(purpose)}</p>
${
  wallets.length
    ? `<ul class="wpick__list">${rows}${WC_ROW}</ul><p class="wpick__note">Wallets installed in this browser are listed first. WalletConnect reaches one on your phone. Siro never sees your key: the wallet signs in its own window.</p>`
    : legacy
      ? `<ul class="wpick__list"><li><button class="wpick__wallet" type="button" data-legacy><span class="wpick__blank" aria-hidden="true"></span><span>Browser wallet</span></button></li>${WC_ROW}</ul>`
      : app
        ? `<ul class="wpick__list wpick__list--apps">${walletAppLinks(location.href)
            .map((l) => `<li><a class="wpick__wallet" href="${esc(l.href)}">${l.name}</a></li>`)
            .join("")}<li><button class="wpick__wallet" type="button" data-wc>More wallets</button></li><li><button class="wpick__wallet" type="button" data-copy>Copy link for another wallet</button></li></ul><p class="wpick__note" role="status" data-note>What you typed, your chats and your Budget stay in this browser. No wallet app? <a href="/budget">Pay with a Budget</a>.</p>`
        : `<ul class="wpick__list">${WC_ROW}</ul><p class="wpick__note">No wallet is installed in this browser. WalletConnect reaches the one on your phone. You can also install MetaMask or Rabby and reload, or <a href="/budget">pay with a Budget</a>.</p>`
}</div>`;
  document.body.append(dlg);

  open = new Promise((resolve) => {
    let picked: Wallet | undefined | null = null;
    const body = dlg.querySelector<HTMLElement>("[data-body]")!;
    const done = (w: Wallet) => {
      if (!dlg.open) return;
      picked = w;
      dlg.close();
    };
    dlg.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      // A click on the backdrop lands on the dialog element itself.
      if (t === dlg || t.closest("[data-close]")) return dlg.close();
      const b = t.closest<HTMLElement>(".wpick__wallet");
      if (!b || b.tagName === "A") return;
      if (b.dataset.wc !== undefined) return void walletConnect(dlg, body, done);
      if (b.dataset.copy !== undefined) {
        const link = location.origin + location.pathname + location.search;
        const note = dlg.querySelector<HTMLElement>("[data-note]")!;
        navigator.clipboard.writeText(link).then(
          () => (note.textContent = "Link copied. Paste it into the browser inside your wallet app."),
          () => (note.textContent = `Copying is blocked here. Type this into your wallet app's browser: ${link}`),
        );
        return;
      }
      picked = b.dataset.legacy !== undefined ? undefined : wallets[Number(b.dataset.i)];
      dlg.close();
    });
    dlg.addEventListener("close", () => {
      dlg.remove();
      open = null;
      back?.focus?.();
      resolve(picked);
    });
  });
  dlg.showModal();
  dlg.querySelector<HTMLElement>(".wpick__wallet, [data-close]")?.focus();
  return open;
}
