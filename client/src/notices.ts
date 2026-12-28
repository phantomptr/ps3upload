import { useEffect, useRef, useSyncExternalStore } from "react";
import { api, type Console, type Transfer } from "./api";
import { baseName, size } from "./format";
import type { Screen } from "./nav";
import { t } from "./strings";

/** What happened while somebody may have looked elsewhere: shown for a moment, and kept under the bell. */
export interface Note {
  id: number;
  tone: "good" | "bad" | "info";
  title: string;
  body?: string;
  at: number;
  read: boolean;
  /** The screen that has more. */
  to?: Screen;
}

const KEY = "ps3upload.notices";
const MOST = 50;
const SHOWN_FOR = 6000;

let kept: Note[] = load();
let shown: Note[] = [];
const watching = new Set<() => void>();

function load(): Note[] {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(found) ? (found as Note[]).slice(0, MOST) : [];
  } catch {
    return [];
  }
}

function changed() {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Full or forbidden: they are there until the window closes.
  }
  for (const tell of watching) tell();
}

/** `quiet`: under the bell only. One that says that something failed stays until it is closed. */
export function notify(note: Pick<Note, "tone" | "title" | "body" | "to">, quiet = false) {
  const now = Date.now();
  const id = Math.max(now, (kept[0]?.id ?? 0) + 1);
  const full: Note = { ...note, id, at: now, read: false };
  kept = [full, ...kept].slice(0, MOST);
  if (!quiet) {
    shown = [...shown, full].slice(-3);
    if (note.tone !== "bad") setTimeout(() => dismiss(id), SHOWN_FOR);
  }
  changed();
}

export function dismiss(id: number) {
  if (!shown.some((n) => n.id === id)) return;
  shown = shown.filter((n) => n.id !== id);
  changed();
}

export function readAll() {
  if (kept.every((n) => n.read)) return;
  kept = kept.map((n) => ({ ...n, read: true }));
  changed();
}

export function clearNotices() {
  kept = [];
  shown = [];
  changed();
}

const watch = (tell: () => void) => {
  watching.add(tell);
  return () => watching.delete(tell);
};
export const useNotices = () => useSyncExternalStore(watch, () => kept);
export const useToasts = () => useSyncExternalStore(watch, () => shown);

const DONE = { upload: "note_sent", download: "note_copied", copy: "note_copied_there" } as const;

/** What to say about transfers that ended since the last look; `before` is what they were then. */
export function ended(before: Map<string, Transfer["status"]>, now: Transfer[], consoles: Console[]) {
  return now
    .filter((j) => {
      const was = before.get(j.id);
      return was !== undefined && was !== j.status && (j.status === "done" || j.status === "failed");
    })
    .map((j) => {
      const name = baseName(j.source);
      const place = consoles.length > 1 ? consoles.find((c) => c.id === j.console)?.name : undefined;
      const good = j.status === "done";
      const title = t(good ? DONE[j.kind] : "note_failed", { name });
      const body = [place, j.message].filter(Boolean).join(": ") || undefined;
      return { tone: good ? "good" : "bad", title, body, to: "activity" } as const;
    });
}

export function useTransferNotices(transfers: Transfer[] | null, consoles: Console[], looking: boolean) {
  const before = useRef<Map<string, Transfer["status"]> | null>(null);
  useEffect(() => {
    if (!transfers) return;
    if (before.current) {
      for (const note of ended(before.current, transfers, consoles)) notify(note, looking);
    }
    before.current = new Map(transfers.map((j) => [j.id, j.status]));
  }, [transfers, consoles, looking]);
}

let waiting = false;
/** For a package that is still being made when its window is closed. */
export async function tellWhenBuilt() {
  if (waiting) return;
  waiting = true;
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const build = await api.packageBuild();
      // Nothing: the window was opened again, and told it itself.
      if (!build || build.state === "stopped") return;
      if (build.state === "running") continue;
      if (build.package) {
        const { path, bytes } = build.package;
        notify({ tone: "good", title: t(build.image ? "game_folder_built_image" : "game_folder_built", { path: baseName(path), size: size(bytes) }), body: path });
      } else {
        notify({ tone: "bad", title: t("note_failed", { name: build.title }), body: build.error ?? undefined });
      }
      await api.endPackageBuild();
      return;
    }
  } catch {
    // The engine is gone, and the package with it: the app says so already.
  } finally {
    waiting = false;
  }
}
