// Winter 2026: ten doors, one tool a day at DOOR_PRICE. Which tool is behind a door is kept in D1 (worker/doors.ts),
// never here, so neither the site's code nor this repository gives away a door that is still closed.

/** The season's look on the site: 16 December 00:00 UTC up to 27 December 00:00 UTC. */
export const SEASON_FROM = Date.UTC(2026, 11, 16);
export const SEASON_UNTIL = Date.UTC(2026, 11, 27);

/** Doors 16 to 25, each open for one UTC day. */
export const FIRST_DOOR = 16;
export const LAST_DOOR = 25;

/** USD per call behind the open door, for the first DOOR_CALLS paid calls of the day. */
export const DOOR_PRICE = "0.001";
export const DOOR_CALLS = 200;

/** The door open at `now`, or null before the first and after the last. */
export function doorAt(now: number): number | null {
  const d = new Date(now);
  if (d.getUTCFullYear() !== 2026 || d.getUTCMonth() !== 11) return null;
  const day = d.getUTCDate();
  return day >= FIRST_DOOR && day <= LAST_DOOR ? day : null;
}

/** What GET /api/doors answers. `tool` is null while a door is closed. */
export type DoorView = { day: number; state: "past" | "open" | "locked"; tool: { id: string; name: string; maker: string; priceUsd: number } | null; left: number };
export type Doors = { priceUsd: number; callsPerDoor: number; today: number | null; closesAt: string | null; doors: DoorView[] };
