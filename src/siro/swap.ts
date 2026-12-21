// Scrooge's swap widget, locked to $SIRO. The frame is another company's page, so nothing loads from it
// until the visitor asks, and it cannot read or move this page.
import { TOKEN } from "../../shared/token";

const ORIGIN = "https://scrooge.exchange";
const MAX_HEIGHT = 1400;

export function mountSwap() {
  const slot = document.getElementById("swap-slot");
  const open = document.getElementById("swap-open");
  if (!slot || !open || !TOKEN) return;
  const ca = TOKEN.ca.toLowerCase();
  open.addEventListener("click", () => {
    const frame = document.createElement("iframe");
    frame.src = `${ORIGIN}/embed?token=${ca}&lock=1&theme=light`;
    frame.title = "Scrooge swap for $SIRO";
    frame.className = "swap__frame";
    frame.allow = "clipboard-write";
    frame.referrerPolicy = "strict-origin";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-to-custom-protocols");
    window.addEventListener("message", (e: MessageEvent) => {
      if (e.origin !== ORIGIN || e.source !== frame.contentWindow) return;
      const d = e.data as { type?: unknown; height?: unknown } | null;
      if (d?.type !== "scrooge:embed-height" || typeof d.height !== "number" || !(d.height > 0)) return;
      frame.style.height = `${Math.min(MAX_HEIGHT, Math.ceil(d.height))}px`;
    });
    slot.replaceChildren(frame);
    frame.focus();
  }, { once: true });
}
