// The open door's price (shared/season.ts). It goes into the 402 quote itself, so an agent sees it before it signs.
import { byId, toUnits } from "../shared/catalog";
import { DOOR_CALLS, DOOR_PRICE, FIRST_DOOR, LAST_DOOR, doorAt, type DoorView, type Doors } from "../shared/season";

export type Door = { day: number; resource: string; left: number };

// The tool behind a day never changes, so calls to the other tools skip the database after the first look.
const behind = new Map<number, string>();

/** The open door when it has calls left. A database error means the normal price. */
export async function openDoor(env: Env, now = Date.now()): Promise<Door | null> {
  const day = doorAt(now);
  if (day === null) return null;
  const row = await env.DB.prepare("SELECT resource, used FROM doors WHERE day = ?1").bind(day).first<{ resource: string; used: number }>().catch(() => null);
  if (!row) return null;
  behind.set(day, row.resource);
  const left = DOOR_CALLS - row.used;
  return left > 0 ? { day, resource: row.resource, left } : null;
}

/** The open door when it is for `resource`. */
export async function doorFor(env: Env, resource: string, now = Date.now()): Promise<Door | null> {
  const day = doorAt(now);
  if (day === null || (behind.has(day) && behind.get(day) !== resource)) return null;
  const door = await openDoor(env, now);
  return door?.resource === resource ? door : null;
}

/** Takes one of the day's calls before the tool runs, so calls in parallel cannot go past the limit. */
export async function takeDoor(env: Env, day: number): Promise<boolean> {
  return !!(await env.DB.prepare("UPDATE doors SET used = used + 1 WHERE day = ?1 AND used < ?2 RETURNING used").bind(day, DOOR_CALLS).first());
}

/** Puts the call back when nothing was charged. */
export async function giveBackDoor(env: Env, day: number): Promise<void> {
  await env.DB.prepare("UPDATE doors SET used = used - 1 WHERE day = ?1 AND used > 0").bind(day).run().catch(() => null);
}

/** What a quote says about the door price. */
export const doorInfo = (d: Door, fullUnits: bigint) => ({
  door: { day: d.day, priceUsd: Number(DOOR_PRICE), fullPriceUsd: Number(fullUnits) / 1e6, callsLeft: d.left, until: new Date(Date.UTC(2026, 11, d.day + 1)).toISOString() },
});
export const DOOR_UNITS = toUnits(DOOR_PRICE);

/** Every door for the site. A closed door's tool is never named. */
export async function doorList(env: Env, now = Date.now()): Promise<Doors> {
  const today = doorAt(now);
  const { results } = await env.DB.prepare("SELECT day, resource, used FROM doors").all<{ day: number; resource: string; used: number }>();
  const rows = new Map(results.map((r) => [r.day, r]));
  const doors: DoorView[] = [];
  for (let day = FIRST_DOOR; day <= LAST_DOOR; day++) {
    const closes = Date.UTC(2026, 11, day + 1);
    const state = now >= closes ? "past" : day === today ? "open" : "locked";
    const row = rows.get(day);
    const r = state !== "locked" && row ? byId(row.resource) : undefined;
    doors.push({
      day,
      state,
      tool: r ? { id: r.id, name: r.name, maker: r.provider.split(" · ")[0], priceUsd: Number(r.price) } : null,
      left: state === "open" && row ? Math.max(0, DOOR_CALLS - row.used) : 0,
    });
  }
  return { priceUsd: Number(DOOR_PRICE), callsPerDoor: DOOR_CALLS, today, closesAt: today === null ? null : new Date(Date.UTC(2026, 11, today + 1)).toISOString(), doors };
}
