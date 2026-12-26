import { useCallback, useEffect, useState } from "react";
import { api, errorText, type Game } from "./api";

/** The games of each PS3, as they were read last: shown at once while they are read again. */
const known = new Map<string, Game[]>();
export const knownGames = (console: string | undefined) => (console && known.get(console)) || [];

export function useGames(console: string) {
  const [games, setGames] = useState<Game[] | null>(known.get(console) ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const load = useCallback(async () => {
    setReading(true);
    try {
      const next = await api.games(console);
      known.set(console, next);
      setGames(next);
      setProblem(null);
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setReading(false);
    }
  }, [console]);
  useEffect(() => void load(), [load]);
  return { games, problem, reading, load };
}

export type GameGroup = "game" | "app" | "data";
/** `other`: a folder without readable information, which is mostly an update. */
export const groupOf = (g: Game): GameGroup => (g.kind === "game" || g.kind === "app" ? g.kind : "data");

/** The games that have all the words, in the title or the ID. */
export function find(games: Game[], words: string): Game[] {
  const all = words.toLowerCase().split(/\s+/).filter(Boolean);
  return games.filter((g) => {
    const text = `${g.title} ${g.id}`.toLowerCase();
    return all.every((w) => text.includes(w));
  });
}

const SIZES = "ps3upload.sizes";
type Sizes = Record<string, number>;
/** A game that was updated has another date, so its old size is not used. */
const key = (console: string, g: Game) => `${console} ${g.path} ${g.modified}`;
const saved = (): Sizes => {
  try {
    return (JSON.parse(localStorage.getItem(SIZES) ?? "{}") as Sizes | null) ?? {};
  } catch {
    return {};
  }
};

/** How much room each game takes, by its path. The PS3 counts one after the other; what it said is kept. */
export function useSizes(console: string, games: Game[] | null) {
  const [sizes, setSizes] = useState(saved);
  useEffect(() => {
    let on = true;
    void (async () => {
      for (const g of games ?? []) {
        if (saved()[key(console, g)] !== undefined) continue;
        // No helper, an old one, or the PS3 is gone: then there are no sizes.
        const answer = await api.measure(console, g.path).catch(() => null);
        if (!on || !answer) return;
        if (!answer.whole) continue;
        const next = { ...saved(), [key(console, g)]: answer.bytes };
        localStorage.setItem(SIZES, JSON.stringify(next));
        setSizes(next);
      }
      if (!on || !games) return;
      // Games of this PS3 that are gone.
      const there = new Set(games.map((g) => key(console, g)));
      const kept = Object.entries(saved()).filter(([k]) => !k.startsWith(`${console} `) || there.has(k));
      localStorage.setItem(SIZES, JSON.stringify(Object.fromEntries(kept)));
    })();
    return () => {
      on = false;
    };
  }, [console, games]);
  return useCallback((g: Game): number | undefined => sizes[key(console, g)], [console, sizes]);
}
