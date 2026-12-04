// At most once a day, ask siroagent.com which CLI version is current, and say so in one line when this one is
// older. It never blocks a command (1.5 s timeout, errors ignored) and never prints in `siro mcp`, where an agent
// reads stdout. SIRO_NO_UPDATE_CHECK=1 turns it off.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./store.js";

const FILE = join(HOME, "update.json");
const DAY = 86_400_000;

/** True when version a is newer than b (plain x.y.z). */
export function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

const read = (): { checkedAt: number; latest: string | null } => {
  try {
    return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { checkedAt: 0, latest: null };
  } catch {
    return { checkedAt: 0, latest: null };
  }
};

export const updateLine = (latest: string | null, current: string, base: string) =>
  latest && newer(latest, current) ? `siro ${latest} is out (this is ${current}). Update: npm i -g ${base}/cli/siro.tgz` : null;

/** The update line, or null. Uses the cached answer when it is under a day old. */
export async function updateNotice(current: string, base = "https://siroagent.com"): Promise<string | null> {
  if (process.env.SIRO_NO_UPDATE_CHECK === "1") return null;
  let s = read();
  if (Date.now() - s.checkedAt > DAY) {
    try {
      const j: any = await fetch(`${base}/cli/latest.json`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json());
      if (typeof j?.version === "string" && /^\d+\.\d+\.\d+$/.test(j.version)) {
        s = { checkedAt: Date.now(), latest: j.version };
        if (!existsSync(HOME)) mkdirSync(HOME, { recursive: true, mode: 0o700 });
        writeFileSync(FILE, JSON.stringify(s));
      }
    } catch {
      /* offline or slow: try again next time */
    }
  }
  return updateLine(s.latest, current, base);
}
