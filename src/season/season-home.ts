// The home page in season: a string of lights made of the last paid calls, and ten doors with one tool each.
import { byId, formatPrice } from "../../shared/catalog";
import type { DoorView } from "../../shared/season";
import { readDoors } from "./season";
import { hangOrnaments, snowCap, snowWindow } from "./season-dress";

type Paid = { resource: string; usd: number; at: number };
const COLOURS = ["#d5303d", "#efb73e", "#2f9a66", "#7fb6e6"];
const ago = (s: number) => {
  const m = Math.max(1, Math.round((Date.now() / 1000 - s) / 60));
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

async function lights(hero: HTMLElement) {
  const box = document.createElement("div");
  box.className = "lights";
  box.setAttribute("aria-hidden", "true");
  hero.before(box);
  const rows: Paid[] = await fetch("/api/ledger?limit=40")
    .then((r) => r.json())
    .then((d: { rows: Paid[] }) => d.rows)
    .catch(() => []);
  const draw = () => {
    const w = box.clientWidth;
    const n = Math.min(Math.max(8, Math.round(w / 46)), rows.length || 24);
    const step = w / n;
    const spans = Math.max(2, Math.round(w / 260));
    const y = (x: number) => 4 + 17 * Math.abs(Math.sin((x / w) * Math.PI * spans));
    let wire = `M0 ${y(0)}`;
    for (let x = 6; x <= w; x += 6) wire += `L${x} ${y(x).toFixed(1)}`;
    const bulbs = Array.from({ length: n }, (_, i) => {
      const x = step * (i + 0.5);
      const c = COLOURS[i % COLOURS.length];
      const lit = !!rows[i];
      return `<g class="bulb${i < 3 ? " is-new" : ""}" data-i="${i}" transform="translate(${x.toFixed(1)} ${y(x).toFixed(1)}) rotate(${((i * 37) % 17) - 8})">
        ${lit ? `<circle class="bulb__glow" cy="13" r="13" fill="${c}" filter="url(#bulb-blur)"/>` : ""}
        <rect x="-2.6" y="-1" width="5.2" height="6" rx="1" fill="#20352b"/>
        <path d="M-4.2 5h8.4c1.4 5-1.6 9.4-4.2 13.4C-2.6 14.4-5.600 10-4.200 5z" fill="${lit ? c : "#b9c0c8"}" stroke="rgba(30,20,20,.28)" stroke-width=".7"/>
        <path d="M-2 7.500c-.6 2.200 0 4.200 1 6" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="1.100" stroke-linecap="round"/>
      </g>`;
    }).join("");
    box.innerHTML = `<svg><defs><filter id="bulb-blur" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="5"/></filter></defs><path class="lights__wire" d="${wire}"/>${bulbs}</svg>`;
  };
  draw();
  addEventListener("resize", draw);
  box.addEventListener("pointerover", (e) => {
    box.querySelector(".lights__tip")?.remove();
    const b = (e.target as Element).closest<SVGGElement>(".bulb");
    const r = b && rows[Number(b.dataset.i)];
    if (!b || !r) return;
    const tip = document.createElement("span");
    tip.className = "lights__tip";
    tip.textContent = `${byId(r.resource)?.name ?? r.resource}, ${formatPrice(String(r.usd))} paid ${ago(r.at)}`;
    const at = b.getBoundingClientRect();
    tip.style.left = `${Math.min(box.clientWidth - 130, Math.max(130, at.left + at.width / 2 - box.getBoundingClientRect().left))}px`;
    box.append(tip);
  });
  box.addEventListener("pointerleave", () => box.querySelector(".lights__tip")?.remove());
}

const BOW = `<svg class="door__bow" viewBox="0 0 64 40" aria-hidden="true"><path d="M30 20C18 2 3 3 4 15c1 11 15 12 26 5zM34 20C46 2 61 3 60 15c-1 11-15 12-26 5z" fill="#d5303d" stroke="#7d101a" stroke-width="1.200"/><path d="M29 21 17 39l8-2 4 2 5-16zM35 21l12 18-8-2-4 2-4-16z" fill="#b21c28" stroke="#7d101a" stroke-width="1.200"/><path d="M26 18C18 10 11 9 9 13M38 18c8-8 15-9 17-5" fill="none" stroke="#7d101a" stroke-opacity=".5"/><rect x="27" y="14" width="10" height="11" rx="3" fill="#d5303d" stroke="#7d101a" stroke-width="1.200"/></svg>`;

async function doors(after: HTMLElement) {
  const data = await readDoors();
  if (!data) return;
  const cheap = formatPrice(String(data.priceUsd));
  const count = data.callsPerDoor;
  const today = data.today;
  const inside = ({ state, tool, left }: DoorView) => {
    if (!tool) return "";
    const deal = state === "open" && left > 0;
    return `<a class="door__in" href="/tools/${tool.id}"><small>${tool.maker}</small><b>${tool.name}</b>${deal ? `<s>${formatPrice(String(tool.priceUsd))}</s>` : ""}<span>${deal ? cheap : state === "open" ? "Used up" : "Closed"}</span></a>`;
  };
  const line = ({ tool, left }: DoorView) =>
    !tool ? "" : left > 0 ? `${tool.name} costs ${cheap} a call until 00:00 UTC, down from ${formatPrice(String(tool.priceUsd))}. ${left} of ${count} calls left.` : `All ${count} calls behind this door are used. ${tool.name} is back to ${formatPrice(String(tool.priceUsd))}.`;
  const past = data.doors.every((d) => d.state === "past");
  const sec = document.createElement("section");
  sec.className = "section home-sec doors";
  sec.id = "doors";
  sec.setAttribute("aria-labelledby", "doors-h");
  sec.innerHTML = `<div class="wrap">
    <div class="doors__head"><h2 id="doors-h">Ten doors. One tool a day for ${cheap}.</h2>
      <p class="lede">The first ${count} calls each day get the price, and it is already in the 402 quote, so your agent sees it before it signs.</p></div>
    <div class="doors__plate face"><ol class="doors__row">${data.doors
      .map((d) => {
        const cls = d.state === "past" ? "is-past is-open" : d.state === "open" ? "is-today" : "is-locked";
        // A past door hangs open, so its leaf is out of the tab order and the link behind it is in.
        return `<li class="door ${cls}">${inside(d)}<button class="door__leaf" type="button" data-d="${d.day}"${d.state === "past" ? ' tabindex="-1" aria-hidden="true"' : ""} aria-label="Door ${d.day}, ${d.state === "open" ? "open it" : "still locked"}">${d.state === "open" ? BOW : ""}<b>${d.day}</b><i class="ball" aria-hidden="true"></i></button></li>`;
      })
      .join("")}</ol><p class="doors__say" role="status">${past ? "All ten doors are closed. Every tool is back to its normal price." : today === null ? `Door ${data.doors[0].day} opens first, at 00:00 UTC.` : "Today's door has the ribbon."}</p></div></div>`;
  after.after(sec);
  const say = sec.querySelector<HTMLElement>(".doors__say")!;
  sec.addEventListener("click", (e) => {
    const leaf = (e.target as Element).closest<HTMLButtonElement>(".door__leaf");
    const d = data.doors.find((x) => x.day === Number(leaf?.dataset.d));
    if (!leaf || !d) return;
    if (d.state === "locked") {
      const first = today ?? new Date().getUTCDate();
      say.textContent = d.day - first === 1 ? "That one opens at 00:00 UTC." : `That one opens in ${d.day - first} days.`;
      return;
    }
    leaf.parentElement!.classList.add("is-open");
    leaf.tabIndex = -1;
    leaf.setAttribute("aria-hidden", "true");
    leaf.parentElement!.querySelector<HTMLElement>(".door__in")?.focus({ preventScroll: true });
    say.textContent = line(d);
  });
  snowCap(sec.querySelector<HTMLElement>(".doors__plate")!, 13);
}

export function winterHome() {
  const hero = document.querySelector<HTMLElement>(".hero")!;
  hangOrnaments();
  void lights(hero);
  snowWindow(document.querySelector<HTMLElement>(".qd")!);
  snowCap(document.querySelector<HTMLElement>(".qf")!, 17);
  void doors(hero);
}
