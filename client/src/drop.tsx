import { Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, errorText, type LocalEntry } from "./api";
import { handOver } from "./device";
import { notify } from "./notices";
import { t } from "./strings";

/** Our desktop app says where dropped files are (client/src-tauri/src/lib.rs). A browser does not: there they
 *  are copied to the engine first. */
declare global {
  interface Window {
    ps3uploadDrop?: (what: "over" | "gone" | string[]) => void;
  }
}

/** The folder of a path here, of any system. */
export function parentOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dir = path.slice(0, cut);
  return dir === "" ? "/" : /^[a-z]:$/i.test(dir) ? `${dir}\\` : dir;
}

async function entriesOf(paths: string[]): Promise<LocalEntry[]> {
  const folders = new Map<string, LocalEntry[]>();
  for (const dir of new Set(paths.map(parentOf))) folders.set(dir, (await api.local(dir)).entries);
  return paths.flatMap((path) => folders.get(parentOf(path))!.find((e) => e.path === path) ?? []);
}

/** Files dropped anywhere on the window. */
export function DropHere({ to, onDrop }: { to: string | null; onDrop: (entries: LocalEntry[]) => void }) {
  const [over, setOver] = useState(false);
  const [copying, setCopying] = useState<number | null>(null);
  const latest = useRef({ to, onDrop });
  latest.current = { to, onDrop };

  useEffect(() => {
    let depth = 0;
    /** Not over an open window: what would come of it is hidden. */
    const free = () => latest.current.to !== null && !document.querySelector("dialog[open]");
    const take = async (get: () => Promise<LocalEntry[]>) => {
      try {
        const entries = await get();
        if (entries.length > 0) latest.current.onDrop(entries);
        else notify({ tone: "bad", title: t("drop_nothing") });
      } catch (e) {
        notify({ tone: "bad", title: errorText(e) || t("engine_gone") });
      } finally {
        setCopying(null);
      }
    };
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!has(e)) return;
      depth += 1;
      setOver(free());
    };
    const leave = (e: DragEvent) => {
      if (has(e) && (depth -= 1) <= 0) setOver(false);
    };
    const move = (e: DragEvent) => {
      // Without this the browser opens the file in place of the app.
      if (has(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      if (!free()) return;
      const items = [...e.dataTransfer!.items].filter((i) => i.kind === "file");
      if (items.some((i) => i.webkitGetAsEntry()?.isDirectory)) {
        notify({ tone: "bad", title: t("drop_folder") });
        return;
      }
      const files = items.flatMap((i) => i.getAsFile() ?? []);
      void take(async () => {
        const entries = [];
        for (const [i, file] of files.entries()) {
          entries.push(await handOver(file, (part) => setCopying(Math.floor(((i + part) / files.length) * 100))));
        }
        return entries;
      });
    };
    window.ps3uploadDrop = (what) => {
      setOver(what === "over" && free());
      if (Array.isArray(what) && free()) void take(() => entriesOf(what));
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", move);
    window.addEventListener("drop", drop);
    return () => {
      delete window.ps3uploadDrop;
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", move);
      window.removeEventListener("drop", drop);
    };
  }, []);

  if (!over && copying === null) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-(--overlay-scrim) p-6 backdrop-blur-sm">
      <div
        role="status"
        className="glass-float anim-toast flex flex-col items-center gap-3 rounded-(--radius-panel) border-2! border-dashed border-(--color-accent)! px-12 py-10 text-center"
      >
        <Upload size={32} aria-hidden className="text-(--accent)" />
        <p className="text-lg font-semibold">
          {copying === null ? t("drop_here", { name: to ?? "" }) : t("bring_busy", { percent: copying })}
        </p>
      </div>
    </div>
  );
}
