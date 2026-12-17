// What every page wears in season: the candy-cane S, red ornaments instead of chrome balls, snow on the plates.
import { byId, formatPrice } from "../../shared/catalog";
import "./season.css";

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** An ornament drawn in the same 24-unit box as the chrome ball it stands in for. */
const ORNAMENT = `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><radialGradient id="orn" cx=".34" cy=".3" r=".8"><stop offset="0" stop-color="#ff9aa0"/><stop offset=".28" stop-color="#d93442"/><stop offset=".72" stop-color="#a81824"/><stop offset="1" stop-color="#6d0d17"/></radialGradient></defs><path d="M12 3.4c0-2 2.6-2 2.4-.2" fill="none" stroke="#8a6a24" stroke-width=".9"/><rect x="9.8" y="3.2" width="4.4" height="3" rx=".6" fill="#d9b25a" stroke="#8a6a24" stroke-width=".5"/><circle cx="12" cy="14" r="8.6" fill="url(#orn)"/><ellipse cx="8.8" cy="10.4" rx="2.3" ry="1.5" transform="rotate(-36 8.8 10.4)" fill="#fff" opacity=".8"/></svg>`;

function defs() {
  document.body.insertAdjacentHTML(
    "beforeend",
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><pattern id="cane" width="150" height="150" patternUnits="userSpaceOnUse" patternTransform="rotate(38)"><rect width="150" height="150" fill="#fffdfb"/><rect width="78" height="150" fill="#c3202d"/><rect x="104" width="16" height="150" fill="#c3202d"/></pattern><linearGradient id="ice" x1="0" y1="0" x2=".25" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".35" stop-color="#cfe8fb"/><stop offset="1" stop-color="#5fa8e0"/></linearGradient><linearGradient id="felt" x1="0" y1="0" x2="1" y2=".6"><stop offset="0" stop-color="#e8434f"/><stop offset=".5" stop-color="#c3202d"/><stop offset="1" stop-color="#8f1420"/></linearGradient></defs></svg>`,
  );
}

/** Snow resting on an element's top edge. The pointer brushes it off and it settles back over half a minute. */
export function snowCap(host: HTMLElement, depth = 15) {
  const cv = document.createElement("canvas");
  cv.className = "snow-cap";
  cv.setAttribute("aria-hidden", "true");
  host.append(cv);
  const g = cv.getContext("2d")!;
  const STEP = 4;
  const BASE = 33;
  let full: number[] = [];
  let now: number[] = [];
  let puffs: { x: number; y: number; vx: number; vy: number; r: number; life: number }[] = [];
  let raf = 0;
  let last = 0;

  const size = () => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = host.clientWidth;
    cv.width = w * dpr;
    cv.height = 48 * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.ceil(w / STEP) + 1;
    full = Array.from({ length: n }, (_, i) => {
      const x = i * STEP;
      const bumps = 0.6 + 0.17 * Math.sin(x / 41 + 1) + 0.11 * Math.sin(x / 17 + 4) + 0.28 * Math.sin(x / 163 + 2);
      const ends = Math.min(1, Math.sqrt(Math.min(x, w - x) / 26));
      return Math.max(0, depth * bumps * ends);
    });
    now = now.length === n ? now : [...full];
  };

  const draw = () => {
    const w = host.clientWidth;
    g.clearRect(0, 0, w, 48);
    g.beginPath();
    g.moveTo(0, BASE);
    now.forEach((h, i) => g.lineTo(i * STEP, BASE - h));
    // The underside hangs a little over the edge, deeper where the snow is deeper.
    for (let i = now.length - 1; i >= 0; i--) g.lineTo(i * STEP, BASE + now[i] * (0.34 + 0.3 * Math.max(0, Math.sin((i * STEP) / 29)) ** 3));
    g.closePath();
    const fill = g.createLinearGradient(0, BASE - depth, 0, BASE + 7);
    fill.addColorStop(0, "#ffffff");
    fill.addColorStop(0.6, "#f6f9fd");
    fill.addColorStop(1, "#c9d5e4");
    g.shadowColor = "rgba(58,78,106,.45)";
    g.shadowBlur = 5;
    g.shadowOffsetY = 2;
    g.fillStyle = fill;
    g.fill();
    g.shadowColor = "transparent";
    g.lineWidth = 1;
    g.strokeStyle = "rgba(120,142,172,.5)";
    g.beginPath();
    now.forEach((h, i) => (i ? g.lineTo(i * STEP, BASE - h) : g.moveTo(0, BASE - h)));
    g.stroke();
    for (const p of puffs) {
      g.globalAlpha = Math.max(0, p.life);
      g.fillStyle = "#fff";
      g.strokeStyle = "rgba(120,142,172,.6)";
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, 7);
      g.fill();
      g.stroke();
    }
    g.globalAlpha = 1;
  };

  const tick = (t: number) => {
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    let moving = puffs.length > 0;
    now = now.map((h, i) => {
      if (full[i] - h < 0.05) return full[i];
      moving = true;
      return h + (full[i] - h) * dt * 0.09;
    });
    puffs = puffs.filter((p) => (p.life -= dt * 1.3) > 0);
    for (const p of puffs) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 160 * dt;
    }
    draw();
    raf = moving ? requestAnimationFrame(tick) : 0;
  };

  host.addEventListener("pointermove", (e) => {
    if (calm() || !cv.isConnected) return;
    const box = host.getBoundingClientRect();
    if (e.clientY - box.top > 26) return;
    const at = Math.round((e.clientX - box.left) / STEP);
    for (let i = at - 7; i <= at + 7; i++) {
      if (!(now[i] > 1)) continue;
      const cut = now[i] * (1 - Math.abs(i - at) / 8);
      now[i] -= cut;
      if (cut > 4 && puffs.length < 70) puffs.push({ x: i * STEP, y: BASE - now[i], vx: (Math.random() - 0.5) * 70 + e.movementX * 5, vy: -30 - Math.random() * 50, r: 1 + Math.random() * 1.9, life: 1 });
    }
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  });
  new ResizeObserver(() => {
    size();
    draw();
  }).observe(host);
}

/** Snow falling inside a dark display, behind its text, as if the display were a window at night. */
export function snowWindow(host: HTMLElement, drift = false) {
  const cv = document.createElement("canvas");
  cv.className = "snow-in";
  cv.setAttribute("aria-hidden", "true");
  host.prepend(cv);
  const g = cv.getContext("2d")!;
  let w = 0;
  let h = 0;
  const flakes = Array.from({ length: 72 }, () => ({ x: Math.random(), y: Math.random(), z: 0.35 + Math.random() * 0.65, p: Math.random() * 7 }));
  const draw = (t: number) => {
    g.clearRect(0, 0, w, h);
    if (drift) {
      // A low drift along the sill.
      g.fillStyle = "rgba(226,234,244,.13)";
      g.beginPath();
      g.moveTo(0, h);
      for (let x = 0; x <= w; x += 8) g.lineTo(x, h - 15 - 8 * Math.sin(x / 90 + 1) - 4 * Math.sin(x / 31));
      g.lineTo(w, h);
      g.fill();
    }
    for (const f of flakes) {
      const y = ((f.y + (t / 1000) * 0.028 * f.z) % 1) * (h + 12) - 6;
      const x = f.x * w + Math.sin(t / 2600 + f.p) * 9 * f.z;
      // Text sits on the left; flakes there stay faint so every line keeps its contrast.
      g.globalAlpha = (x < w * 0.62 ? 0.2 : 0.62) * f.z;
      g.fillStyle = "#eef3fa";
      g.beginPath();
      g.arc(x, y, 0.7 + f.z * 1.7, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
  };
  let seen = true;
  const loop = (t: number) => {
    if (!seen || !cv.isConnected) return;
    draw(t);
    if (!calm()) requestAnimationFrame(loop);
  };
  new ResizeObserver(() => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    w = host.clientWidth;
    h = cv.clientHeight;
    cv.width = w * dpr;
    cv.height = h * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(performance.now());
  }).observe(host);
  new IntersectionObserver(([e]) => {
    const was = seen;
    seen = e.isIntersecting;
    if (seen && !was) requestAnimationFrame(loop);
  }).observe(host);
  requestAnimationFrame(loop);
}

// The header's frozen snow and hat. One em of the wordmark is 100 units, with 0,0 at the middle of a letter's
// x-height, so the pieces stay on their letters in whichever system font the reader gets.
const LUMP: Record<string, string> = {
  s: `<path class="ice" d="M-27 2-24-7-13-12 2-13 17-12 26-5 27 4 23 8 20 18 16 7 8 5 4 11 0 5-11 5-16 10-19 24-23 9Z"/><path class="ice__cut" d="M-24-7-14-3-11 5M2-13 6-3 8 5M26-5 16-1 16 7M-14-3 6-3 16-1"/><path class="rime" d="M-27-3C-28-9-21-11-17-11-14-18-4-19 0-15 7-19 17-18 19-12 25-12 29-6 26-2 20 0 18-5 12-5 7-2 3-6-2-5-8-1-12-5-17-4-21 0-25 0-27-3Z"/>`,
  i: `<path class="ice" d="M-12-20-8-27 4-28 11-22 11-16 7-14 5-6 1-14-5-14-8-9Z"/><path class="ice__cut" d="M-8-27-3-21-5-14M4-28 5-21 7-14"/><path class="rime" d="M-12-21C-13-27-7-30-3-29 1-33 9-31 10-26 14-24 13-20 9-20 5-18 3-22-1-21-5-18-10-18-12-21Z"/>`,
  r: `<path class="ice" d="M-20 1-17-8-6-12 8-11 17-5 18 4 14 8 11 18 7 7-3 6-7 11-10 25-14 8Z"/><path class="ice__cut" d="M-17-8-8-3-7 6M8-11 5-3 7 7M-8-3 5-3"/><path class="rime" d="M-20-4C-21-10-15-12-11-11-8-17 2-17 5-12 12-14 18-9 17-4 13-1 10-5 5-5 1-2-3-6-8-4-12 0-18 0-20-4Z"/>`,
  o: `<g transform="rotate(15) translate(3 1)"><path class="felt" d="M-27-5C-24-31-8-50 12-49 30-48 42-34 44-17 35-25 29-27 23-25 26-18 27-11 27-5Z"/><path class="felt__fold" d="M23-25C17-31 11-34 4-35M18-6C18-14 16-20 12-25"/><circle class="fur" cx="45" cy="-13" r="9"/><path class="fur" d="M-29 6C-36 3-35-9-27-10-22-15-15-11-12-13-6-16 0-12 4-13 10-16 16-12 19-13 26-15 34-9 32-2 34 5 27 9 22 7 16 11 10 7 6 8 0 11-6 7-10 8-17 11-23 10-29 6Z"/></g>`,
};
/** Frozen snow on the candy-cane S, in the mark's own 741 by 980 box. */
const MARK_ICE = `<svg class="frost" viewBox="0 0 741 980" aria-hidden="true"><path class="ice" d="M130 70 180-10 330-50 560-55 730-25 775 40 765 125 715 140 690 265 645 135 560 130 520 215 480 130 350 135 300 160 262 290 215 170 150 150Z"/><path class="ice__cut" d="M180-10 270 45 300 160M560-55 520 40 560 130M775 40 650 50 645 135M270 45 520 40 650 50"/><path class="rime" d="M125 50C110-15 180-45 225-35 260-105 370-110 410-70 480-115 590-100 610-60 690-85 790-40 775 25 740 60 700 15 650 20 600 55 540 10 480 20 420 60 360 15 300 25 250 70 150 95 125 50Z"/><path class="ice" d="M-55 985-40 890 30 850 170 845 270 885 300 985 240 1010 0 1010Z"/><path class="ice__cut" d="M30 850 70 925 40 1010M170 845 165 925 210 1010M-40 890 70 925 165 925 270 885"/><path class="rime" d="M-50 905C-65 850 0 815 45 830 85 770 180 785 200 830 255 825 305 870 280 915 240 935 210 890 160 895 110 930 70 885 20 900-10 930-40 930-50 905Z"/></svg>`;

type Paid = { resource: string; usd: number; at: number };
const COLOURS = ["#d5303d", "#efb73e", "#2f9a66", "#7fb6e6"];
const ago = (s: number) => {
  const m = Math.max(1, Math.round((Date.now() / 1000 - s) / 60));
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/** A string of lights under the token strip on every page. Each lit bulb is one of the last paid calls. */
async function lights() {
  const ask = document.querySelector(".ask");
  const strip = document.querySelector(".tok");
  if (!strip) return;
  const box = document.createElement("div");
  box.className = "lights";
  box.setAttribute("aria-hidden", "true");
  // Ask is a fixed grid: there the string hangs over the top of the conversation row.
  if (ask) ask.append(box);
  else strip.append(box);
  const rows: Paid[] = await fetch("/api/ledger?limit=40")
    .then((r) => r.json())
    .then((d: { rows?: Paid[] }) => d.rows ?? [])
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

const WORD = [..."siro"].map((c) => `<span class="brand__l">${c}<svg class="frost" viewBox="-50 -60 100 100" aria-hidden="true">${LUMP[c]}</svg></span>`).join("");

function frostLogos() {
  // Ask's bar has the mark alone; in season it carries the same wordmark as the other pages.
  const home = document.querySelector(".abar__home");
  if (home && !home.querySelector(".brand__word")) home.insertAdjacentHTML("beforeend", `<span class="brand__word"></span>`);
  document.querySelectorAll(".rail .brand__word, .abar__home .brand__word").forEach((el) => (el.innerHTML = WORD));
  document.querySelectorAll(".brand__mark > svg, .empty__s > svg, .lost__s > svg").forEach((el) => el.insertAdjacentHTML("afterend", MARK_ICE));
}

const LEDGES = ".face:not(.sq, .key, .quote), .plate, .lost__art, .dock, .more__menu, .search, .menu-sheet";
const WINDOWS = "main > .display, main > .wrap > .display, .act.display, .docs__live, .instr__display, .bd-readout, .tl-quote > .display, .tl-deck__display";

/** Snow on every raised plate and menu, and behind the text of the main dark displays. Safe to call again after a page redraws. */
function snowAll() {
  document.querySelectorAll<HTMLElement>(LEDGES).forEach((el) => {
    if (!el.querySelector(":scope > .snow-cap")) snowCap(el, el.matches(".dock, .more__menu") ? 9 : 13);
  });
  document.querySelectorAll<HTMLElement>(WINDOWS).forEach((el) => {
    if (!el.querySelector(":scope > .snow-in")) snowWindow(el);
  });
}

/** Runs on every page, after the shell has drawn the frame. */
export function dress() {
  document.documentElement.dataset.season = "xmas";
  // Its own address, so no browser keeps the hat in its cache after the season.
  document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute("href", "/favicon-winter.svg");
  defs();
  frostLogos();
  void lights();
  snowAll();
  // Menus, dialogs and the Budget and tool panels are drawn later, so they get their snow as they appear.
  let due = 0;
  new MutationObserver(() => {
    if (!due)
      due = requestAnimationFrame(() => {
        due = 0;
        snowAll();
      });
  }).observe(document.body, { childList: true, subtree: true });
}
export function hangOrnaments() {
  document.querySelectorAll<HTMLElement>(".gauge__ball, .strip__ball").forEach((el) => (el.innerHTML = ORNAMENT));
}
