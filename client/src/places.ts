/** The PS3's drives and folders in words: its own names say little. */
import { SYSTEMS } from "./library";
import { t } from "./strings";

/** `dev_hdd0`, with or without what is before it. */
export function driveName(path: string): string {
  const name = path.replace(/^\//, "").split("/")[0]!;
  const usb = /^dev_usb(\d+)$/.exec(name);
  if (usb) return t("drive_usb", { number: Number(usb[1]) + 1 });
  if (name === "dev_hdd0") return t("drive_internal");
  if (name === "dev_bdvd") return t("drive_disc");
  if (/^dev_(flash|blind)/.test(name)) return t("drive_system");
  return name;
}

/** A whole path: "Internal drive / photo". */
export const placeName = (path: string) => [driveName(path), ...path.split("/").filter(Boolean).slice(1)].join(" / ");

const DISCS = { PS3ISO: "ps3", PS2ISO: "ps2", PSXISO: "ps1", DVDISO: "dvd", BDISO: "bd" } as const;
const FOLDERS = { game: "folder_game", home: "folder_home", packages: "folder_packages", photo: "storage_photo", music: "storage_music", video: "storage_video", tmp: "storage_temp" } as const;

/** What is in one of the usual folders of a drive. */
export function folderHint(path: string): string | null {
  const [drive, name, ...more] = path.split("/").filter(Boolean);
  if (!drive || !name || more.length) return null;
  if (Object.hasOwn(DISCS, name)) return t("folder_discs", { system: SYSTEMS[DISCS[name as keyof typeof DISCS]] });
  return drive === "dev_hdd0" && Object.hasOwn(FOLDERS, name) ? t(FOLDERS[name as keyof typeof FOLDERS]) : null;
}
