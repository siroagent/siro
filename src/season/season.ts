// The winter season on the site. It starts and ends by the clock, so no deploy is needed to put it up or take it down.
// ?xmas shows the look outside the season; the doors still come from the server, so a closed one stays closed.
import { SEASON_FROM, SEASON_UNTIL, doorAt, type Doors } from "../../shared/season";

const asked = new URLSearchParams(location.search).has("xmas");
export const inSeason = () => asked || (Date.now() >= SEASON_FROM && Date.now() < SEASON_UNTIL);

export const readDoors = (): Promise<Doors | null> => fetch("/api/doors").then((r) => (r.ok ? (r.json() as Promise<Doors>) : null)).catch(() => null);

/** Today's door when it is for this tool and has calls left. Nothing is fetched on a day without a door. */
export async function doorForTool(id: string) {
  if (doorAt(Date.now()) === null) return null;
  const d = await readDoors();
  const open = d?.doors.find((x) => x.state === "open" && x.tool?.id === id && x.left > 0);
  return d && open ? { priceUsd: d.priceUsd, left: open.left, of: d.callsPerDoor } : null;
}
