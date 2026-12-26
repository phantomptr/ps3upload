import { useEffect, useState } from "react";
import { api } from "./api";
import { duration, size } from "./format";
import { t } from "./strings";

/** Every file costs a moment of its own: 13 small ones a second on a real PS3 (2026-12-24). */
const PER_FILE = 1 / 13;
/** Slower than a cable, and long enough that somebody would like to know. */
const SLOW = 4_000_000;
const LONG = 20 * 60;

export const sendingTime = (bytes: number, files: number, speed: number) => bytes / speed + files * PER_FILE;

/** How much is about to be sent, and how long that takes at the speed this PS3 had so far. */
export function HowLong({ console, bytes, files }: { console: string; bytes: number | null; files: number }) {
  const [speed, setSpeed] = useState<number | null>(null);
  useEffect(() => {
    let on = true;
    // Without it the size alone is shown.
    void api.speed(console).then((s) => on && setSpeed(s.bytes_per_second), () => undefined);
    return () => {
      on = false;
    };
  }, [console]);
  if (!bytes) return null;
  const time = speed ? sendingTime(bytes, files, speed) : null;
  return (
    <p className="mt-3 text-(--muted)" role="status">
      {time && speed
        ? t("how_long", { size: size(bytes), time: duration(time), speed: `${size(speed)}/s` })
        : t("how_long_size", { size: size(bytes) })}
      {time && speed && speed < SLOW && time > LONG ? ` ${t("how_long_cable")}` : ""}
    </p>
  );
}

/** What these files and folders of the engine's computer come to. */
export function useSize(entries: { path: string; dir: boolean; size: number }[]): { bytes: number | null; files: number } {
  const [sum, setSum] = useState<{ key: string; bytes: number | null; files: number } | null>(null);
  const folders = entries.some((e) => e.dir);
  const key = entries.map((e) => e.path).join("\n");
  useEffect(() => {
    if (!folders) return;
    let on = true;
    void api.localSize(key.split("\n")).then(
      (s) => on && setSum({ key, bytes: s.bytes, files: s.files ?? 0 }),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [folders, key]);
  if (!folders) return { bytes: entries.reduce((n, e) => n + e.size, 0), files: entries.length };
  return sum?.key === key ? sum : { bytes: null, files: 0 };
}
