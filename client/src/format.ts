export function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 || value >= 99.95 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function duration(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The PS3's `YYYYMMDDHHMMSS`, on its own clock, as `2026-12-24 02:15`. */
export function stamp(raw: string): string {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)/.exec(raw);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : "";
}

export function join(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

/** The drive a path of the PS3 is on: /dev_hdd0. */
export const drive = (path: string) => `/${path.split("/")[1] ?? ""}`;

export function baseName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

/** An iPhone gives an app a folder with a very long name; in its Files app it is called PS3Upload. */
const OWN = /^.*\/Containers\/Data\/Application\/[^/]+\/Documents(?=\/|$)/;

/** A path of this device, for people. */
export const place = (path: string) => path.replace(OWN, "PS3Upload");
/** The way to a folder of this computer, one step after the other: from the home folder when it is in there. */
export function crumbsOf(path: string, home: string | null, homeName: string): { name: string; path: string }[] {
  const own = OWN.exec(path)?.[0];
  const from = own ?? (home && (path === home || path.startsWith(home + (home.includes("\\") ? "\\" : "/"))) ? home : null);
  const back = path.includes("\\") ? "\\" : "/";
  // A drive of Windows is "C:\", a network folder starts with "\\", and everything else with "/".
  const top = from ?? /^([a-z]:\\|\\\\[^\\]+\\[^\\]+|\/)/i.exec(path)?.[0] ?? "";
  const way = [{ name: from ? (own ? "PS3Upload" : homeName) : top, path: top }];
  for (const name of path.slice(top.length).split(/[/\\]/).filter(Boolean)) {
    const last = way.at(-1)!.path;
    way.push({ name, path: last.endsWith(back) ? last + name : last + back + name });
  }
  return way;
}
/** Nothing above it is the person's. */
export const isTop = (path: string) => place(path) === "PS3Upload";

/** `game.iso`, a part of a large one (`game.iso.0`), or a PS1 disc: `.bin` with its `.cue`. */
export function isDisc(name: string): boolean {
  return /\.(iso(\.\d{1,2})?|bin|cue|img)$/i.test(name);
}

/** What the engine can unpack. */
export const isArchive = (name: string) => /\.(zip|7z)$/i.test(name);

/** A plugin for the PS3. */
export const isPlugin = (name: string) => /\.sprx$/i.test(name);

export function isPackage(name: string): boolean {
  return name.toLowerCase().endsWith(".pkg");
}
