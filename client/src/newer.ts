/** Which games have newer updates, as far as somebody asked since the window opened. */
import { useSyncExternalStore } from "react";
import { api, type GameUpdate } from "./api";
import type { Item } from "./library";

/** By PS3 and game: another PS3 may have another version. */
const found = new Map<string, number>();
let now: { count: number; left: number; failed: number } | null = null;
let version = 0;
const listeners = new Set<() => void>();
const tell = () => {
  version += 1;
  listeners.forEach((l) => l());
};
const listen = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const canUpdate = (id: string | null): id is string => /^[A-Z]{4}\d{5}$/.test(id ?? "");
export function remember<T extends { updates: GameUpdate[] }>(console: string, id: string, answer: T): T {
  found.set(`${console} ${id}`, answer.updates.length);
  tell();
  return answer;
}

/** Asks Sony's server about one game after the other: only when somebody wants it. How many have updates. */
export async function lookForAll(console: string, games: Item[]): Promise<{ newer: number; failed: number }> {
  const ids = [...new Set(games.filter((g) => g.group === "game" || (g.group === "disc" && g.system === "ps3")).map((g) => g.id))].filter(canUpdate);
  now = { count: ids.length, left: ids.length, failed: 0 };
  tell();
  let newer = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      if (remember(console, id, await api.gameUpdates(console, id)).updates.length) newer += 1;
    } catch {
      failed += 1;
    }
    now = { ...now, left: now.left - 1 };
    tell();
  }
  now = null;
  tell();
  return { newer, failed };
}

/** It was installed: nothing is known until somebody asks again. */
export function forgetNewer(console: string, id: string) {
  if (found.delete(`${console} ${id}`)) tell();
}

export function useNewer(console: string) {
  useSyncExternalStore(listen, () => version);
  return { looking: now, has: (id: string | null) => !!id && (found.get(`${console} ${id}`) ?? 0) > 0 };
}
