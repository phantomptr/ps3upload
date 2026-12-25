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
