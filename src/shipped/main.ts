import { mountShell } from "../shell";
import "./shipped.css";

mountShell("shipped");

// The 25-wallet goal: the live count from /api/stats, the same rule the weekly buyback uses. The number in the
// HTML stays if the read fails.
const countEl = document.querySelector<HTMLElement>("[data-outside-count]");
if (countEl) {
  fetch("/api/stats")
    .then((r) => (r.ok ? r.json() : null))
    .then((s: { outside?: { payers?: number } } | null) => {
      const n = s?.outside?.payers;
      if (typeof n === "number") countEl.textContent = String(n);
    })
    .catch(() => undefined);
}
