export interface Console {
  id: string;
  name: string;
  host: string;
  ftp_port: number;
  http_port: number;
  has_password: boolean;
}

export interface Found {
  host: string;
  what: string;
}

export interface Status {
  helper: string | null;
  webman: string | null;
  firmware: string | null;
  game: string | null;
  uptime: string | null;
  runtime: string | null;
  sensors: {
    cpu_c: number | null;
    rsx_c: number | null;
    fan_percent: number | null;
    /** A program has the fan, not the PS3 itself; `null`: cannot be told or changed. */
    fan_taken: boolean | null;
  };
  volumes: { path: string; free: number }[];
  web_commands: boolean;
  can_install: boolean;
  /** `null`: cannot be told or changed. */
  starts_with_ps3: boolean | null;
}

export interface Game {
  path: string;
  id: string;
  title: string;
  version: string | null;
  kind: "game" | "app" | "data" | "other";
  modified: string;
}

export interface Save {
  path: string;
  user: string;
  name: string;
  title: string;
  detail: string | null;
  modified: string;
}

export interface RemoteEntry {
  name: string;
  dir: boolean;
  size: number;
  modified: string;
  can_change: boolean;
}

export interface RemoteFolder {
  path: string;
  entries: RemoteEntry[];
  can_add: boolean;
}

export interface LocalEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
}

export interface LocalFolder {
  path: string;
  parent: string | null;
  entries: LocalEntry[];
}

export interface Options {
  existing: "replace" | "skip_same_size";
  verify: boolean;
  install: boolean;
}

export interface Transfer {
  id: string;
  kind: "upload" | "download";
  console: string;
  source: string;
  dest: string;
  options: Options;
  status: "queued" | "running" | "paused" | "done" | "failed" | "cancelled";
  message: string | null;
  files_total: number;
  files_done: number;
  skipped: number;
  links: number;
  bytes_total: number;
  bytes_done: number;
  current: string | null;
  bytes_per_second: number | null;
}

/** The engine itself did not answer (not: the PS3 did not). */
export class EngineGone extends Error {}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new EngineGone();
  }
  const answer = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new Error(answer?.error ?? `${response.status}`);
  return answer as T;
}

const at = (id: string) => `/consoles/${encodeURIComponent(id)}`;

export const api = {
  version: () => call<{ version: string }>("GET", "/version"),
  /** Saves the bug report into the Downloads folder. */
  report: () => call<{ path: string }>("POST", "/report"),
  consoles: () => call<Console[]>("GET", "/consoles"),
  addConsole: (input: Partial<Console> & { password?: string }) =>
    call<Console>("POST", "/consoles", input),
  editConsole: (id: string, input: Partial<Console> & { password?: string }) =>
    call<Console>("PATCH", at(id), input),
  removeConsole: (id: string) => call<object>("DELETE", at(id)),
  discover: () => call<Found[]>("POST", "/discover"),
  status: (id: string) => call<Status>("GET", `${at(id)}/status`),
  files: (id: string, path: string) =>
    call<RemoteFolder>("GET", `${at(id)}/files?path=${encodeURIComponent(path)}`),
  makeDir: (id: string, path: string) => call<object>("POST", `${at(id)}/mkdir`, { path }),
  rename: (id: string, from: string, to: string) =>
    call<object>("POST", `${at(id)}/rename`, { from, to }),
  remove: (id: string, path: string) => call<object>("POST", `${at(id)}/delete`, { path }),
  install: (id: string, path: string) => call<object>("POST", `${at(id)}/install`, { path }),
  notify: (id: string, message: string) => call<object>("POST", `${at(id)}/notify`, { message }),
  boot: (id: string, on: boolean) => call<object>("POST", `${at(id)}/boot`, { on }),
  /** Degrees; `null`: the PS3 decides. */
  fan: (id: string, target: number | null) => call<object>("POST", `${at(id)}/fan`, { target }),
  games: (id: string) => call<Game[]>("GET", `${at(id)}/games`),
  saves: (id: string) => call<{ users: string[]; saves: Save[] }>("GET", `${at(id)}/saves`),
  restore: (id: string, source: string, user: string) =>
    call<{ kept: string | null }>("POST", `${at(id)}/saves/restore`, { source, user }),
  /** The picture of a game or save, for an <img>. `modified` makes a new one of it when it changed. */
  picture: (id: string, item: { path: string; modified: string }) =>
    `/api${at(id)}/picture?path=${encodeURIComponent(item.path)}&at=${item.modified}`,
  /** A plugin of this computer; `null` stops the one that runs. */
  run: (id: string, path: string | null) => call<object>("POST", `${at(id)}/run`, { path }),
  /** Where the Play screen connects to (engine: play.rs). */
  playUrl: (id: string, want: "control" | "menu" | "remote") =>
    `${location.origin.replace(/^http/, "ws")}/api${at(id)}/play?picture=${want === "remote"}&menu=${want === "menu"}`,
  power: (id: string, action: "shutdown" | "restart") =>
    call<object>("POST", `${at(id)}/power`, { action }),
  local: (path: string | null) =>
    call<LocalFolder>("GET", `/local?path=${encodeURIComponent(path ?? "")}`),
  transfers: () => call<Transfer[]>("GET", "/transfers"),
  send: (console: string, source: string, into: string, options: Options) =>
    call<Transfer>("POST", "/transfers", { kind: "upload", console, source, into, options }),
  fetch: (console: string, source: string, into: string) =>
    call<Transfer>("POST", "/transfers", { kind: "download", console, source, into }),
  act: (id: string, action: "pause" | "resume" | "cancel") =>
    call<Transfer>("POST", `/transfers/${id}/${action}`),
  forget: (id: string) => call<object>("DELETE", `/transfers/${id}`),
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
