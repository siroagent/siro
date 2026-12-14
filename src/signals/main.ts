import { mountShell } from "../shell";
import "../shipped/shipped.css";
import "../siro/siro.css";
import "./signals.css";

mountShell("signals");

type Row = { id: number; symbol: string; source: string; stance: string; summary: string; entry: number; exit: number | null; move_pct: number | null; result: string | null; note: string | null; at: number; due: number };
type Sum = { calls: number; wins: number; losses: number; flat: number; noCall: number; void: number; pending: number; hitRatePct: number | null; avgMovePct: number | null };

const $ = <T extends Element>(s: string) => document.querySelector(s) as T;
const usd = (n: number | null) => (n === null ? "" : `$${n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(3) : n.toPrecision(3)}`);
const pct = (n: number | null) => (n === null ? "" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(2)}%`);
const when = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ");
const text = (tag: string, t: string, cls = "") => {
  const el = document.createElement(tag);
  el.textContent = t;
  if (cls) el.className = cls;
  return el;
};

function setSum(key: string, t: string) {
  $<HTMLElement>(`[data-sum="${key}"]`).textContent = t;
}

async function load() {
  try {
    const res = await fetch("/api/signals?limit=500");
    if (!res.ok) throw new Error(String(res.status));
    const d = (await res.json()) as { summary: Sum; rows: Row[]; rules: { watchlist: string[] } };
    const s = d.summary;
    setSum("calls", s.calls ? `${s.calls} bullish or bearish calls graded, plus ${s.noCall} with no call${s.void ? ` and ${s.void} void` : ""}` : "None graded yet. The first grades land 24 hours after the first signal.");
    setSum("wl", s.calls ? `${s.wins} won, ${s.losses} lost, ${s.flat} flat${s.hitRatePct !== null ? `: ${s.hitRatePct}% of wins and losses were wins` : ""}` : "None yet");
    setSum("avg", s.avgMovePct !== null ? `${pct(s.avgMovePct)} in the direction of the call, over 24 hours` : "None yet");
    setSum("pending", `${s.pending} signal${s.pending === 1 ? "" : "s"} waiting for their 24 hours`);
    $<HTMLElement>("[data-watch]").textContent = d.rules.watchlist.join(", ");

    const table = $<HTMLTableElement>("[data-rows]");
    const body = table.tBodies[0];
    body.replaceChildren(
      ...d.rows.map((r) => {
        const tr = document.createElement("tr");
        const stance = text("td", r.stance, `sig__stance sig__stance--${r.stance.replace(/\s+/g, "-")}`);
        stance.title = r.summary;
        const result = text("td", r.result ?? `due ${when(r.due)}`, `sig__res sig__res--${(r.result ?? "pending").replace(/\s+/g, "-")}`);
        if (r.note) result.append(text("small", r.note, "sig__note"));
        tr.append(
          text("td", when(r.at), "mono"),
          text("td", r.symbol, "sig__sym"),
          stance,
          text("td", usd(r.entry), "num mono"),
          text("td", usd(r.exit), "num mono"),
          text("td", pct(r.move_pct), "num mono"),
          result,
          text("td", r.source === "paid" ? "paid call" : "watchlist", "small"),
        );
        return tr;
      }),
    );
    table.hidden = d.rows.length === 0;
    $<HTMLElement>("[data-empty]").hidden = d.rows.length > 0;
  } catch {
    for (const k of ["calls", "wl", "avg", "pending"]) setSum(k, "Could not read the log. It is also at /api/signals.");
  }
}

load();
