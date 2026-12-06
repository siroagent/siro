// The runs table under "Buyback, burn and usage rebate": read from /api/burns. With no run yet, or when the
// file cannot be read, the static line in the HTML stays.
type Run = { at: string; revenueUsd: number; siroBurned: string; burnTx: string; buyTx: string; rebates: { payer: string }[]; boost?: { usd: number }; sent?: { payer: string }[] };

const TX = "https://robinhoodchain.blockscout.com/tx/";
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;
const link = (label: string, tx: string) => `<a href="${TX}${esc(tx)}" target="_blank" rel="noopener noreferrer">${label} ${short(esc(tx))}</a>`;

export async function mountBurns() {
  const box = document.getElementById("burn-runs");
  if (!box) return;
  try {
    const r = await fetch("/api/burns");
    if (!r.ok) return;
    const runs = ((await r.json()) as { runs: Run[] }).runs;
    if (!runs.length) return;
    const rows = runs
      .slice()
      .reverse()
      .map((x) => {
        const day = new Date(x.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
        return `<tr><td><time datetime="${esc(x.at)}">${day}</time></td><td class="num">$${x.revenueUsd.toFixed(2)}</td><td class="num">${esc(x.siroBurned)}</td><td class="num">${x.boost ? `$${x.boost.usd.toFixed(2)}` : "none"}</td><td class="num">${(x.sent ?? x.rebates).length}</td><td>${link("buy", x.buyTx)} · ${link("burn", x.burnTx)}</td></tr>`;
      })
      .join("");
    box.innerHTML = `<div class="burn__scroll" tabindex="0" role="region" aria-label="Runs, newest first"><table class="table burn__table"><caption class="sr">Runs, newest first</caption><thead><tr><th scope="col">Date</th><th scope="col" class="num">Paid by agents</th><th scope="col" class="num">$SIRO burned</th><th scope="col" class="num">Added by treasury</th><th scope="col" class="num">Wallets paid back</th><th scope="col">Transactions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  } catch {
    // keep the static line
  }
}
