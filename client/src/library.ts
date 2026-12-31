import { useCallback, useEffect, useState } from "react";
import { api, type Disc, type DiscInfo, errorText, type Game, type System } from "./api";

export type Group = "game" | "disc" | "app" | "data";

/** Something on the PS3 that can be started, or belongs to a game: a folder of the Game menu, or a disc image. */
export interface Item {
  path: string;
  id: string | null;
  title: string;
  version: string | null;
  group: Group;
  picture: string;
  modified: string;
  /** Of a disc image; a game's folder has to be added up first (useSizes). */
  size?: number;
  system?: System;
  /** Nobody can start it. */
  encrypted?: boolean;
  /** What is deleted with it. */
  files: string[];
}

export const SYSTEMS: Record<System, string> = {
  ps3: "PS3",
  ps2: "PS2",
  ps1: "PS1",
  dvd: "DVD",
  bd: "Blu-ray",
  unknown: "?",
};

interface Known {
  games: Game[];
  discs: Disc[];
}
/** What each PS3 has, as it was read last: shown at once while it is read again. */
const known = new Map<string, Known>();
/** What was found out about disc images. */
const infos = new Map<string, DiscInfo>();
const infoKey = (d: Disc) => `${d.path} ${d.size} ${d.modified}`;

/** `other`: a folder without readable information, which is mostly an update. */
const groupOf = (g: Game): Group => (g.kind === "game" || g.kind === "app" ? g.kind : "data");

function itemsOf(console: string, { games, discs }: Known): Item[] {
  const all: Item[] = games.map((g) => ({
    path: g.path,
    id: g.id,
    title: g.title,
    version: g.version,
    group: groupOf(g),
    picture: api.picture(console, g),
    modified: g.modified,
    files: [g.path],
  }));
  for (const d of discs) {
    const info = infos.get(infoKey(d));
    all.push({
      path: d.path,
      id: info?.id ?? null,
      title: info?.title ?? d.name,
      version: info?.version ?? null,
      group: "disc",
      // Asked for again once it is known.
      picture: `${api.discPicture(console, d)}${info ? "" : "&early"}`,
      modified: d.modified,
      size: d.size,
      system: info && info.system !== "unknown" ? info.system : d.system,
      encrypted: info?.encrypted,
      files: d.files,
    });
  }
  return all.sort((a, b) => a.title.localeCompare(b.title));
}

export const knownItems = (console: string | undefined): Item[] => {
  const found = console && known.get(console);
  return found ? itemsOf(console, found) : [];
};

/** The games and disc images of a PS3. */
export function useItems(console: string) {
  const [items, setItems] = useState<Item[] | null>(known.has(console) ? knownItems(console) : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [round, setRound] = useState(0);
  const load = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    let on = true;
    void (async () => {
      setReading(true);
      try {
        const games = await api.games(console);
        const before = known.get(console);
        known.set(console, { games, discs: before?.discs ?? [] });
        if (!on) return;
        setItems(knownItems(console));
        setProblem(null);
        const discs = await api.discs(console);
        known.set(console, { games, discs });
        if (!on) return;
        setItems(knownItems(console));
        setReading(false);
        // One after the other: the PS3 has few connections to give.
        for (const d of discs) {
          if (infos.has(infoKey(d))) continue;
          const info = await api.disc(console, d).catch(() => null);
          if (!on || !info) break;
          infos.set(infoKey(d), info);
          setItems(knownItems(console));
        }
      } catch (e) {
        if (on) setProblem(errorText(e));
      } finally {
        if (on) setReading(false);
      }
    })();
    return () => {
      on = false;
    };
  }, [console, round]);
  return { items, problem, reading, load };
}

/** Keep the playable entry in All and search. Data stays separate for file actions and storage totals. */
export function libraryCards(items: Item[]): Item[] {
  const playable = new Set(
    items
      .filter((g) => g.group === "game" || (g.group === "disc" && g.system === "ps3" && !g.encrypted))
      .map((g) => g.id?.toUpperCase()),
  );
  return items.filter((g) => g.group !== "data" || !g.id || !playable.has(g.id.toUpperCase()));
}

/** The version that plays: a game or its disc starts with the update that is installed for it. */
export function plays(item: Item, all: Item[]): string | null {
  if (item.group !== "disc" && item.group !== "game") return item.version;
  const versions = [item, ...all.filter((o) => o.group === "data" && sameGame(item.id, o.id))].flatMap((o) => o.version ?? []);
  return versions.toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] ?? null;
}

/** The ones that have all the words, in the title or the ID. */
export function find<T extends { title: string; id: string | null }>(items: T[], words: string): T[] {
  const all = words.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((g) => {
    const text = `${g.title} ${g.id ?? ""}`.toLowerCase();
    return all.every((w) => text.includes(w));
  });
}

/** BLES01234: the same game, whether it is a disc image, an update, its data or its save. */
export const sameGame = (id: string | null, other: string | null) =>
  !!id && !!other && id.length >= 9 && other.slice(0, 9).toUpperCase() === id.slice(0, 9).toUpperCase();

const SIZES = "ps3upload.sizes";
type Sizes = Record<string, number>;
/** A game that was updated has another date, so its old size is not used. */
const key = (console: string, g: Item) => `${console} ${g.path} ${g.modified}`;
const saved = (): Sizes => {
  try {
    return (JSON.parse(localStorage.getItem(SIZES) ?? "{}") as Sizes | null) ?? {};
  } catch {
    return {};
  }
};

/** How much room each game takes. The PS3 counts one after the other; what it said is kept. */
export function useSizes(console: string, items: Item[] | null) {
  const [sizes, setSizes] = useState(saved);
  // Again when there are others, not when a title was found.
  const which = (items ?? []).filter((i) => i.size === undefined).map((g) => key(console, g)).join("\n");
  useEffect(() => {
    let on = true;
    const folders = (items ?? []).filter((i) => i.size === undefined);
    void (async () => {
      for (const g of folders) {
        if (saved()[key(console, g)] !== undefined) continue;
        // No helper, an old one, or the PS3 is gone: then there are no sizes.
        const answer = await api.measure(console, g.path).catch(() => null);
        if (!on || !answer) return;
        if (!answer.whole) continue;
        const next = { ...saved(), [key(console, g)]: answer.bytes };
        localStorage.setItem(SIZES, JSON.stringify(next));
        setSizes(next);
      }
      if (!on || !items) return;
      // Games of this PS3 that are gone.
      const there = new Set(folders.map((g) => key(console, g)));
      const kept = Object.entries(saved()).filter(([k]) => !k.startsWith(`${console} `) || there.has(k));
      localStorage.setItem(SIZES, JSON.stringify(Object.fromEntries(kept)));
    })();
    return () => {
      on = false;
    };
    // `which` stands for the items.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [console, which]);
  return useCallback((g: Item): number | undefined => g.size ?? sizes[key(console, g)], [console, sizes]);
}

/** What the PS3 is asked to start, by name and picture, for the message about it. */
export type Startable = Pick<Item, "path" | "title">;
