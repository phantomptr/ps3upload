import {
  Activity,
  Boxes,
  Bug,
  Cable,
  CircleHelp,
  Cpu,
  FolderTree,
  HardDrive,
  Heart,
  HeartPulse,
  Images,
  Gamepad2,
  LayoutDashboard,
  LayoutGrid,
  type LucideIcon,
  MonitorPlay,
  Plug,
  Save,
  Send,
  Settings,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { Key } from "./strings";

/** The screens, with the names, icons, sections and order of PS4Upload and PS5Upload. "payloads" is Plugins, the word of
 *  PS3 users, and lower down: hardly anybody needs it on a PS3 (owner, 2026-12-30). */
export const SCREENS = {
  home: { label: "nav_home", icon: LayoutDashboard },
  play: { label: "nav_play", icon: MonitorPlay },
  "bug-report": { label: "nav_bug_report", icon: Bug },
  games: { label: "nav_games", icon: Gamepad2 },
  send: { label: "nav_install", icon: Send },
  saves: { label: "nav_saves", icon: Save },
  photos: { label: "nav_photos", icon: Images },
  files: { label: "nav_files", icon: FolderTree },
  storage: { label: "nav_storage", icon: HardDrive },
  console: { label: "nav_console", icon: Cpu },
  payloads: { label: "nav_payloads", icon: Boxes },
  connection: { label: "nav_connection", icon: Cable },
  health: { label: "nav_health", icon: HeartPulse },
  activity: { label: "nav_activity", icon: Activity },
  settings: { label: "nav_settings", icon: Settings },
  mcp: { label: "nav_mcp", icon: Plug },
  help: { label: "nav_help", icon: CircleHelp },
  thanks: { label: "nav_thanks", icon: Heart },
  more: { label: "nav_more", icon: LayoutGrid },
} as const satisfies Record<string, { label: Key; icon: LucideIcon }>;
export type Screen = keyof typeof SCREENS;

export const FIXED: Screen[] = ["home", "play", "bug-report"];
export const SECTIONS: { title: Key; screens: Screen[] }[] = [
  { title: "nav_section_games", screens: ["games", "send", "saves", "photos"] },
  { title: "nav_section_files", screens: ["files", "storage"] },
  { title: "nav_section_console", screens: ["console"] },
  { title: "nav_section_connect", screens: ["connection"] },
  { title: "nav_section_diagnostics", screens: ["health", "activity", "payloads"] },
  { title: "nav_section_app", screens: ["settings", "mcp", "help", "thanks"] },
];
export const PHONE: Screen[] = ["home", "send", "play", "files", "more"];

function current(): Screen {
  const name = location.hash.replace(/^#\/?/, "").split("?")[0]!;
  return Object.hasOwn(SCREENS, name) ? (name as Screen) : "home";
}

export const href = (screen: Screen) => `#/${screen}`;
/** `ask` goes into the address: what the screen opens with. */
export const go = (screen: Screen, ask?: Record<string, string>) => {
  location.hash = ask ? `${href(screen)}?${new URLSearchParams(ask)}` : href(screen);
};
/** What this screen was opened with. */
export const asked = (name: string) => new URLSearchParams(location.hash.split("?")[1]).get(name);

/** The open screen; the window's back and forward work. */
export function useScreen(): Screen {
  const [screen, setScreen] = useState(current);
  useEffect(() => {
    const changed = () => setScreen(current());
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  return screen;
}
