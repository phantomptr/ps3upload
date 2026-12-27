import type { Clock } from "./api";

/** What there is to say about the PS3's clock. `right`; `zone`: it shows the right time with a time zone that is not set
 *  right; `elsewhere`: its own time is right, and it shows that of another time zone; `off`; `lost`: it was reset;
 *  `unknown`: the PS3 does not say which time zone it has. */
export type ClockState = "right" | "zone" | "elsewhere" | "off" | "lost" | "unknown";

const near = (seconds: number) => Math.abs(seconds) <= 60;

/** `minutes`: how far what it shows is off, or its time zone. */
export function clockState(c: Clock): { state: ClockState; minutes: number } {
  const minutes = Math.round(Math.abs(c.shown ?? c.world) / 60);
  if (c.lost) return { state: "lost", minutes };
  if (c.shown === null || c.zone === null) return { state: "unknown", minutes };
  if (near(c.shown)) return c.zone === 0 ? { state: "right", minutes } : { state: "zone", minutes: Math.abs(c.zone) };
  return { state: near(c.world) ? "elsewhere" : "off", minutes };
}

/** How many minutes the time here is ahead of UTC now. */
export const zoneHere = () => -new Date().getTimezoneOffset();
