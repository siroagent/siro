// What every page wears in season: the candy-cane S, red ornaments instead of chrome balls, snow on the plates.
import "./season.css";

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** An ornament drawn in the same 24-unit box as the chrome ball it stands in for. */
const ORNAMENT = `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><radialGradient id="orn" cx=".34" cy=".3" r=".8"><stop offset="0" stop-color="#ff9aa0"/><stop offset=".28" stop-color="#d93442"/><stop offset=".72" stop-color="#a81824"/><stop offset="1" stop-color="#6d0d17"/></radialGradient></defs><path d="M12 3.4c0-2 2.6-2 2.4-.2" fill="none" stroke="#8a6a24" stroke-width=".9"/><rect x="9.8" y="3.2" width="4.4" height="3" rx=".6" fill="#d9b25a" stroke="#8a6a24" stroke-width=".5"/><circle cx="12" cy="14" r="8.6" fill="url(#orn)"/><ellipse cx="8.8" cy="10.4" rx="2.3" ry="1.5" transform="rotate(-36 8.8 10.4)" fill="#fff" opacity=".8"/></svg>`;

function defs() {
  document.body.insertAdjacentHTML(
    "beforeend",
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><pattern id="cane" width="150" height="150" patternUnits="userSpaceOnUse" patternTransform="rotate(38)"><rect width="150" height="150" fill="#fffdfb"/><rect width="78" height="150" fill="#c3202d"/><rect x="104" width="16" height="150" fill="#c3202d"/></pattern></defs></svg>`,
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
    if (calm()) return;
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
export function snowWindow(host: HTMLElement) {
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
    // A low drift along the sill.
    g.fillStyle = "rgba(226,234,244,.13)";
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += 8) g.lineTo(x, h - 15 - 8 * Math.sin(x / 90 + 1) - 4 * Math.sin(x / 31));
    g.lineTo(w, h);
    g.fill();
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
    if (!seen) return;
    draw(t);
    if (!calm()) requestAnimationFrame(loop);
  };
  new ResizeObserver(() => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    w = host.clientWidth;
    h = host.clientHeight;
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

/** Runs on every page, after the shell has drawn the frame. */
export function dress() {
  document.documentElement.dataset.season = "xmas";
  defs();
}
export function hangOrnaments() {
  document.querySelectorAll<HTMLElement>(".gauge__ball, .strip__ball").forEach((el) => (el.innerHTML = ORNAMENT));
}
