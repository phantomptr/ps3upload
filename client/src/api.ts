import type { Access, Agent, Agents, Calls, routes, tools } from "./mcp";
import { zoneHere } from "./care";
import { inWords, said } from "./said";
import { t } from "./strings";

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
  /** `null`: only a newer helper can tell, and start games. */
  running: Running | null;
  disc: InDrive | null;
  /** `null`: nobody but the PS3 itself can have its fan. */
  fan: Fan | null;
  clock: Clock | null;
}

/** `auto`: the PS3 decides; then the smart ones; then degrees. */
export type FanChoice = "auto" | "quiet" | "balanced" | "cool" | "60" | "65" | "70" | "75";

export interface Fan {
  choice: FanChoice;
  /** `ours`: the PS3's firmware keeps it below `keep` degrees for us. */
  holder: "ps3" | "ours" | "other";
  keep: number | null;
  /** It did not stay as chosen. */
  trouble: boolean;
}

export interface Clock {
  /** `right`; `zone`: it shows the right time with a time zone that is not set right; `elsewhere`: its own time is right, and
   *  it shows that of another time zone; `off`; `lost`: it was reset, as after a power cut with an empty battery. */
  state: "right" | "zone" | "elsewhere" | "off" | "lost" | "unknown";
  /** How far what it shows is off; for `zone`, how far its time zone is. */
  minutes: number;
  /** Seconds that what the PS3 shows is ahead of the time here; `null`: it does not say which time zone it has. */
  shown: number | null;
  /** The same without any time zones. */
  world: number;
  /** Minutes the PS3's time zone and summer time are ahead of the ones here. */
  zone: number | null;
  /** The PS3 sets a lost clock by itself; it did so since it was turned on. */
  itself: boolean;
  mended: boolean;
  /** PS3Upload keeps it right. */
  keep: boolean;
  /** The PS3 may have frozen after something PS3Upload did there by itself: it does nothing by itself any more. */
  ended: boolean;
}

export interface Running {
  /** `busy`: something starts, ends or is open in the menu. */
  state: "menu" | "game" | "busy";
  id: string | null;
  title: string | null;
}

export type System = "ps3" | "ps2" | "ps1" | "dvd" | "bd" | "unknown";

export interface InDrive {
  /** `real`: a disc; else an image, which `path` names. */
  what: "none" | "real" | System;
  path: string | null;
}

/** A disc image on the PS3. */
export interface Disc {
  path: string;
  name: string;
  system: System;
  size: number;
  modified: string;
  files: string[];
}

export interface DiscInfo {
  system: System;
  id: string | null;
  title: string | null;
  version: string | null;
  encrypted: boolean;
}

export interface GameDetails {
  path: string;
  id: string;
  title: string | null;
  version: string | null;
  needs: string | null;
  category: string | null;
  content_id: string | null;
  starts: boolean;
  background: boolean;
}

export interface GameUpdate {
  version: string;
  size: number;
  needs: string | null;
}

/** Updates that are being fetched from Sony's server. */
export interface Fetching {
  state: "running" | "done" | "failed" | "stopped";
  /** The PS3 they are for. */
  console: string;
  id: string;
  title: string;
  bytes_done: number;
  bytes_total: number;
  files_done: number;
  files_total: number;
  error: string | null;
}

/** An archive that is being unpacked on the engine's computer. */
export interface Unpacking {
  state: "running" | "done" | "failed" | "stopped";
  name: string;
  bytes_done: number;
  bytes_total: number;
  folder: string | null;
  error: string | null;
}

/** Where a person has files on the engine's computer. */
export interface Place {
  kind: "home" | "documents" | "desktop" | "downloads" | "drive";
  name: string;
  path: string;
}

/** A photo or video on the PS3. */
export interface Media {
  path: string;
  name: string;
  video: boolean;
  size: number;
  modified: string;
}

export interface AutoSave {
  folder: string;
  looked: number | null;
  problem: string | null;
}

export interface Leftover {
  path: string;
  name: string;
  kind: "package" | "waiting" | "part" | "save" | "settings";
  size: number | null;
  modified: string;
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
  /** Milliseconds since 1970. */
  changed?: number | null;
}

export interface LocalFolder {
  path: string;
  parent: string | null;
  entries: LocalEntry[];
}

export interface GameExtra {
  path: string;
  rel: string;
  title: string;
  package_title: string | null;
  content_id: string | null;
  version: string | null;
  kind: "update" | "dlc" | "game" | "package";
  bytes: number;
  readable: boolean;
  has_eboot: boolean;
  home_ready_eboot: boolean;
}

export interface GameOmitted {
  name: string;
  kind: "firmware_update" | "bonus_videos";
  bytes: number;
}

export interface GameFolder {
  root: string;
  game_dir: string;
  title: string;
  title_id: string;
  version: string | null;
  category: string;
  content_id: string;
  bytes: number;
  files: number;
  dirs: number;
  links: number;
  eboot: "sce" | "elf" | "unknown";
  eboot_flags: number | null;
  eboot_app_type: number | null;
  eboot_home_ready: boolean;
  extras: GameExtra[];
  omitted: GameOmitted[];
  warnings: ("needs_home_executable" | "links_ignored")[];
}

export interface BuiltPackage {
  path: string;
  bytes: number;
  content_id: string;
  title: string;
  title_id: string;
  files: number;
}

export interface PackageBuild {
  state: "running" | "done" | "failed" | "stopped";
  /** A disc image, not a package. */
  image: boolean;
  title: string;
  bytes_done: number;
  bytes_total: number;
  package: BuiltPackage | null;
  error: string | null;
}

export interface RemotePairSlot {
  slot: number;
  state: "used" | "free" | "missing";
}

export interface RemotePairing {
  slots: RemotePairSlot[];
  paired: number;
  free: number;
  missing: number;
}

export interface RemotePairResult {
  paired: boolean;
  restarted: boolean;
  pairing: RemotePairing;
}

export interface Options {
  existing: "replace" | "skip_same_size";
  verify: boolean;
  install: boolean;
  /** A copy on the PS3: the original goes once all of it is there. */
  moves?: boolean;
}

export interface Transfer {
  /** The smallest goes first; 0 when nobody chose. */
  turn?: number;
  id: string;
  kind: "upload" | "download" | "copy";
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

export interface Update {
  /** Whether this PS3Upload can put a newer version in its own place. */
  can: boolean;
  running: boolean;
  done: number;
  total: number;
  error: string | null;
}

/** The engine itself did not answer (not: the PS3 did not). */
export class EngineGone extends Error {
  constructor() {
    super(t("engine_gone"));
  }
}

/** The engine said no. 409: something is there already. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** For a question about a folder: `other` when it is not there. Any other answer is a failure, and no "empty". */
export const orMissing =
  <T,>(other: T) =>
  (e: unknown): T => {
    if (e instanceof Refused && e.status === 404) return other;
    throw e;
  };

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
  const answer = inWords((await response.json().catch(() => null)) as { error?: string } | null);
  if (!response.ok) throw new Refused(response.status, answer?.error ?? `${response.status}`);
  return answer as T;
}

const at = (id: string) => `/consoles/${encodeURIComponent(id)}`;
/** The size and time tell an image from another one with its name. */
const image = (d: Disc) => new URLSearchParams({ path: d.path, size: `${d.size}`, at: d.modified }).toString();

/** A picture of the Play screen into the Downloads folder of the engine's computer. */
async function capture(png: Blob): Promise<{ path: string }> {
  const response = await fetch("/api/captures", { method: "POST", body: png }).catch(() => {
    throw new EngineGone();
  });
  const answer = (await response.json().catch(() => null)) as { path: string; error?: string } | null;
  if (!response.ok || !answer) throw new Refused(response.status, said(answer?.error ?? `${response.status}`));
  return answer;
}

export interface Plugins {
  /** The PS3 does not say whether it still runs. `at`: milliseconds since 1970. */
  last: { name: string; path: string; at: number } | null;
  used: { name: string; path: string }[];
}

/** Staying open in the menu bar or the system tray (engine: window.rs). */
export interface WindowChoice {
  close: boolean;
  minimize: boolean;
  /** The words in the icon's menu. */
  show: string;
  quit: string;
}
export interface WindowView extends WindowChoice {
  can: boolean;
  available: boolean;
  mac: boolean;
}

export interface KeptSave {
  name: string;
  user: string;
  title: string;
  detail: string | null;
  /** The newest first. `at`: as the PS3 writes times. */
  states: { path: string; at: string }[];
}

/** What was played while PS3Upload was there to see it (engine: played.rs). */
export interface Played {
  id: string;
  title: string | null;
  last: number;
  seconds: number;
  times: number;
}
/** `limit`: bytes per second; `null`: as fast as it goes. */
export interface Pace {
  limit: number | null;
  awake: boolean;
}

export type AlertService = "ntfy" | "discord" | "telegram" | "webhook";
/** Messages to a phone (engine: alerts.rs). */
export interface Alerts {
  channels: { id: string; service: AlertService; at: string }[];
  events: { done: boolean; failed: boolean; hot: boolean };
}

/** Where phones go to be a controller (engine: phone.rs), also as a QR code: `path` in a square of `size`. */
export interface Invitation {
  url: string;
  path: string;
  size: number;
}

/** One thing about a game that was looked at (engine: doctor.rs). */
export interface Finding {
  what: "gone" | "empty" | "part" | "encrypted" | "disc" | "unreadable" | "sfo" | "update" | "program" | "starts" | "damaged" | "system" | "system_old" | "room" | "room_ok" | "hot" | "busy";
  level: "ok" | "hint" | "bad";
  detail: string | null;
}

export interface Trophy {
  id: number;
  grade: "bronze" | "silver" | "gold" | "platinum";
  hidden: boolean;
  name: string;
  detail: string;
  earned: boolean;
  /** Milliseconds since 1970, by the PS3's clock. */
  at: number | null;
  picture: string;
}
export interface TrophySet {
  user: string;
  title: string;
  trophies: Trophy[];
}
/** What happens at a time of day while PS3Upload is open (engine: clocked.rs). */
export interface Task {
  id: string;
  what: "send" | "backup" | "off";
  /** Minutes since midnight here. */
  at: number;
  /** Monday is 0; none: every day. */
  days: number[];
}

export const api = {
  window: () => call<WindowView>("GET", "/window"),
  windowChoose: (choice: WindowChoice) => call<WindowView>("POST", "/window", choice),
  invitePhone: (id: string) => call<Invitation>("POST", `${at(id)}/phone`),
  phonesUrl: () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/phones`,
  checkGame: (id: string, path: string) => call<Finding[]>("GET", `${at(id)}/game/check?path=${encodeURIComponent(path)}`),
  /** Files and folders whose name has all the words. `whole`: everything was looked at. */
  find: (id: string, words: string, path: string) =>
    call<{ found: { path: string; dir: boolean; size: number }[]; whole: boolean }>("GET", `${at(id)}/find?words=${encodeURIComponent(words)}&path=${encodeURIComponent(path)}`),
  /** Sends 24 MB there and back. Bytes per second. */
  testSpeed: (id: string) => call<{ answer_ms: number; up: number; down: number }>("POST", `${at(id)}/speed`),
  trophies: (id: string, title: string) => call<TrophySet[]>("GET", `${at(id)}/trophies?title=${encodeURIComponent(title)}`),
  tasks: (id: string) => call<Task[]>("GET", `${at(id)}/tasks?zone=${-new Date().getTimezoneOffset()}`),
  addTask: (id: string, task: Omit<Task, "id">) => call<Task[]>("POST", `${at(id)}/tasks`, { ...task, zone: -new Date().getTimezoneOffset() }),
  removeTask: (id: string, task: string) => call<Task[]>("DELETE", `${at(id)}/tasks/${task}`),
  alerts: () => call<Alerts>("GET", "/alerts"),
  chooseAlerts: (events: Alerts["events"]) => call<Alerts>("POST", "/alerts", events),
  addAlert: (service: AlertService, secret: string, chat: string) => call<Alerts>("POST", "/alerts/channels", { service, secret, chat }),
  testAlert: (id: string) => call<object>("POST", `/alerts/channels/${id}`),
  removeAlert: (id: string) => call<Alerts>("DELETE", `/alerts/channels/${id}`),
  /** The beginning of a text on the PS3. */
  text: (id: string, path: string) => call<{ text: string; whole: boolean }>("GET", `${at(id)}/text?path=${encodeURIComponent(path)}`),
  /** What happened last, the newest last. */
  log: (lines: number) => call<{ lines: string[] }>("GET", `/log?lines=${lines}`),
  pace: () => call<Pace>("GET", "/pace"),
  setPace: (pace: Partial<Pace>) => call<Pace>("POST", "/pace", pace),
  /** Whether the PS3 is turned off when everything was sent. */
  offWhenDone: (id: string) => call<{ on: boolean }>("GET", `${at(id)}/off-when-done`),
  setOffWhenDone: (id: string, on: boolean) => call<{ on: boolean }>("POST", `${at(id)}/off-when-done`, { on }),
  played: (id: string) => call<Played[]>("GET", `${at(id)}/played`),
  forgetPlayed: (id: string) => call<object>("DELETE", `${at(id)}/played`),
  update: () => call<Update>("GET", "/update"),
  /** What SourceForge has, signed by us. */
  updateNewest: () => call<{ version: string }>("GET", "/update/newest"),
  updateInstall: () => call<Update>("POST", "/update"),
  capture,
  version: () => call<{ version: string; private: boolean }>("GET", "/version"),
  /** Saves the bug report into the Downloads folder. */
  report: () => call<{ path: string }>("POST", "/report"),
  consoles: () => call<Console[]>("GET", "/consoles"),
  addConsole: (input: Partial<Console> & { password?: string }) =>
    call<Console>("POST", "/consoles", input),
  editConsole: (id: string, input: Partial<Console> & { password?: string }) =>
    call<Console>("PATCH", at(id), input),
  removeConsole: (id: string) => call<object>("DELETE", at(id)),
  discover: () => call<Found[]>("POST", "/discover"),
  status: (id: string) => call<Status>("GET", `${at(id)}/status?zone=${zoneHere()}`),
  files: (id: string, path: string) =>
    call<RemoteFolder>("GET", `${at(id)}/files?path=${encodeURIComponent(path)}`),
  makeDir: (id: string, path: string) => call<object>("POST", `${at(id)}/mkdir`, { path }),
  rename: (id: string, from: string, to: string) =>
    call<object>("POST", `${at(id)}/rename`, { from, to }),
  remove: (id: string, path: string) => call<object>("POST", `${at(id)}/delete`, { path }),
  install: (id: string, path: string) => call<object>("POST", `${at(id)}/install`, { path }),
  notify: (id: string, message: string) => call<object>("POST", `${at(id)}/notify`, { message }),
  boot: (id: string, on: boolean) => call<object>("POST", `${at(id)}/boot`, { on }),
  fan: (id: string, choice: FanChoice) => call<{ fan: Fan | null; saved: boolean }>("POST", `${at(id)}/fan`, { choice }),
  /** `set`: now, so that the PS3 shows the time of this device. */
  setClock: (id: string, what: { set?: boolean; keep?: boolean; itself?: boolean }) =>
    call<object>("POST", `${at(id)}/clock`, { ...what, zone: zoneHere() }),
  games: (id: string) => call<Game[]>("GET", `${at(id)}/games`),
  game: (id: string, path: string) =>
    call<GameDetails>("GET", `${at(id)}/game?path=${encodeURIComponent(path)}`),
  /** The large picture behind a game, for an <img>. */
  background: (id: string, path: string) =>
    `/api${at(id)}/picture?large=true&path=${encodeURIComponent(path)}`,
  discs: (id: string) => call<Disc[]>("GET", `${at(id)}/discs`),
  disc: (id: string, disc: Disc) => call<DiscInfo>("GET", `${at(id)}/disc?${image(disc)}`),
  discPicture: (id: string, disc: Disc) => `/api${at(id)}/picture?${image(disc)}`,
  /** Puts an image into the PS3's drive; `null` takes it out. */
  loadDisc: (id: string, path: string | null) => call<object>("POST", `${at(id)}/disc`, { path }),
  /** A game's folder or a disc image; `null`: what is in the drive. */
  start: (id: string, path: string | null) => call<object>("POST", `${at(id)}/start`, { path }),
  /** `game`: the ID of the one that somebody agreed to close; another one stays open. */
  closeGame: (id: string, game: string | null) => call<object>("POST", `${at(id)}/close`, { id: game }),
  /** Newer updates of a game. The engine asks Sony's server for them. */
  gameUpdates: (id: string, title: string) =>
    call<{ has: string | null; updates: GameUpdate[] }>("GET", `${at(id)}/updates?title=${encodeURIComponent(title)}`),
  getUpdates: (id: string, title: string, name: string) =>
    call<Fetching>("POST", `${at(id)}/updates`, { title, name }),
  fetching: () => call<Fetching | null>("GET", "/updates"),
  /** Stops the one that runs, or forgets the one that ended. */
  endFetching: () => call<object>("DELETE", "/updates"),
  leftovers: (id: string) => call<Leftover[]>("GET", `${at(id)}/leftovers`),
  tidyUp: (id: string, paths: string[]) => call<object>("POST", `${at(id)}/leftovers`, { paths }),
  unpack: (path: string) => call<Unpacking>("POST", "/unpack", { path }),
  /** Gets a file from an address first. */
  fetchLink: (link: string) => call<Unpacking>("POST", "/unpack", { link }),
  unpacking: () => call<Unpacking | null>("GET", "/unpack"),
  /** Stops it, or forgets what came out. Files that a transfer needs stay. */
  endUnpacking: () => call<object>("DELETE", "/unpack"),
  /** What a disc image of this computer is. */
  inspectDisc: (path: string) =>
    call<{ info: DiscInfo; size: number; folder: string }>("POST", "/disc-images/inspect", { path }),
  saves: (id: string) => call<{ users: string[]; saves: Save[] }>("GET", `${at(id)}/saves`),
  restore: (id: string, source: string, user: string) =>
    call<object>("POST", `${at(id)}/saves/restore`, { source, user }),
  /** The backups that were made by themselves. */
  keptSaves: (id: string) => call<KeptSave[]>("GET", `${at(id)}/saves/kept`),
  /** Backing saves up by itself; `null`: off. */
  localMkdir: (path: string, name: string) => call<LocalEntry>("POST", "/local/mkdir", { path, name }),
  autoSave: (id: string) => call<AutoSave | null>("GET", `${at(id)}/saves/auto`),
  setAutoSave: (id: string, folder: string | null) =>
    call<{ plan: AutoSave | null; started: number }>("POST", `${at(id)}/saves/auto`, { folder }),
  /** The picture of a game or save, for an <img>. `modified` makes a new one of it when it changed. */
  picture: (id: string, item: { path: string; modified: string }) =>
    `/api${at(id)}/picture?path=${encodeURIComponent(item.path)}&at=${item.modified}`,
  /** Somebody's own plugins: the one started last on this PS3, and those used before. */
  plugins: (id: string) => call<Plugins>("GET", `${at(id)}/run`),
  /** A plugin of this computer; `null` stops the one that runs. */
  run: (id: string, path: string | null) => call<object>("POST", `${at(id)}/run`, { path }),
  /** Where the Play screen connects to (engine: play.rs). */
  playUrl: (id: string, want: "control" | "menu" | "remote") =>
    `${location.origin.replace(/^http/, "ws")}/api${at(id)}/play?picture=${want === "remote"}&menu=${want === "menu"}`,
  remotePairing: (id: string) => call<RemotePairing>("GET", `${at(id)}/remote-play/pairing`),
  pairRemotePlay: (id: string) =>
    call<RemotePairResult>("POST", `${at(id)}/remote-play/pair`, { confirm: true }),
  power: (id: string, action: "shutdown" | "restart") =>
    call<object>("POST", `${at(id)}/power`, { action }),
  local: (path: string | null) =>
    call<LocalFolder>("GET", `/local?path=${encodeURIComponent(path ?? "")}`),
  /** What files and folders of the engine's computer come to; `null`: it took too long to add up. */
  localSize: (paths: string[]) => call<{ bytes: number | null; files: number | null }>("POST", "/local/size", { paths }),
  /** How fast this PS3 took large files so far. */
  speed: (id: string) => call<{ bytes_per_second: number | null }>("GET", `${at(id)}/speed`),
  places: () => call<Place[]>("GET", "/places"),
  media: (id: string) => call<Media[]>("GET", `${at(id)}/media`),
  inspectGameFolder: (path: string) =>
    call<GameFolder>("POST", "/game-folders/inspect", { path }),
  /** Starts it; one at a time. */
  buildPackage: (path: string, image: boolean) =>
    call<PackageBuild>("POST", "/game-folders/package", { path, image }),
  packageBuild: () => call<PackageBuild | null>("GET", "/game-folders/package"),
  /** Stops the one that runs, or forgets the one that ended. */
  endPackageBuild: () => call<object>("DELETE", "/game-folders/package"),
  importGame: (
    console: string,
    path: string,
    extras: string[],
    options: Options,
    replace: boolean,
  ) => call<Transfer[]>("POST", "/game-folders/import", { console, path, extras, options, replace }),
  transfers: () => call<Transfer[]>("GET", "/transfers"),
  send: (console: string, source: string, into: string, options: Options) =>
    call<Transfer>("POST", "/transfers", { kind: "upload", console, source, into, options }),
  fetch: (console: string, source: string, into: string) =>
    call<Transfer>("POST", "/transfers", { kind: "download", console, source, into }),
  /** From one place on the PS3 to another. */
  copy: (console: string, source: string, into: string, moves: boolean) =>
    call<Transfer>("POST", "/transfers", { kind: "copy", console, source, into, options: { moves } }),
  measure: (id: string, path: string) =>
    call<{ bytes: number; files: number; folders: number; whole: boolean }>("GET", `${at(id)}/size?path=${encodeURIComponent(path)}`),
  act: (id: string, action: "pause" | "resume" | "cancel" | "first") =>
    call<Transfer>("POST", `/transfers/${id}/${action}`),
  forget: (id: string) => call<object>("DELETE", `/transfers/${id}`),
  /** The MCP & API screen (engine: mcp/, agents.rs). */
  assistants: {
    access: () => call<Access>("GET", "/mcp/access"),
    allow: (change: boolean) => call<Access>("PUT", "/mcp/access", { read_only: !change }),
    calls: () => call<Calls>("GET", "/mcp/calls"),
    /** Starts their programs to ask them: takes some seconds. */
    all: () => call<Agents>("GET", "/mcp/agents"),
    add: (agent: string) => call<Agent>("POST", `/mcp/agents/${agent}`),
    remove: (agent: string) => call<Agent>("DELETE", `/mcp/agents/${agent}`),
    api: () => call<Parameters<typeof routes>[0]>("GET", "/openapi.json"),
    /** As an assistant gets them. */
    tools: async () => {
      const ask = { jsonrpc: "2.0", id: 1, method: "tools/list" };
      const headers = { "content-type": "application/json" };
      const response = await fetch("/mcp", { method: "POST", headers, body: JSON.stringify(ask) }).catch(() => {
        throw new EngineGone();
      });
      if (!response.ok) throw new Refused(response.status, `${response.status}`);
      return (await response.json()) as Parameters<typeof tools>[0];
    },
  },
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
