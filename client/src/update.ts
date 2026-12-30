/** Whether there is a newer PS3Upload. Asks GitHub for the last release, or SourceForge when GitHub does not answer, and
 *  tells them nothing. */
import { api } from "./api";

export const RELEASES = "https://github.com/phantomptr/ps3upload/releases";
export const COPIES = "https://sourceforge.net/projects/phantomptr/files/PS3Upload/";
const LATEST = "https://api.github.com/repos/phantomptr/ps3upload/releases/latest";
const DAY = 24 * 60 * 60 * 1000;
const ASKED = "ps3upload.update";
const FOUND = "ps3upload.update.found";

export function isNewer(theirs: string, ours: string): boolean {
  const numbers = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const [a, b] = [numbers(theirs), numbers(ours)];
  if (!a || !b) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at]! > b[at]!;
}

async function onGitHub(): Promise<unknown> {
  const response = await fetch(LATEST, { signal: AbortSignal.timeout(8_000) });
  if (response.status === 404) return null; // no release yet
  if (!response.ok) throw new Error(String(response.status));
  return ((await response.json()) as { tag_name?: unknown }).tag_name;
}

/** The newer version's number, or `null` when this is the newest. Throws when neither place answers. */
export async function newerVersion(ours: string): Promise<string | null> {
  const tag = await onGitHub().catch(async (why: Error) => {
    const copy = await api.updateNewest().catch((other: Error) => {
      throw new Error(`GitHub: ${why.message}. SourceForge: ${other.message}`);
    });
    return copy.version;
  });
  return typeof tag === "string" && isNewer(tag, ours) ? tag.replace(/^v/, "") : null;
}

/** The same by itself, at most once a day, and silent when it does not work. */
export async function dailyCheck(ours: string): Promise<string | null> {
  if (Date.now() - Number(localStorage.getItem(ASKED) ?? 0) < DAY) {
    const known = localStorage.getItem(FOUND);
    return known && isNewer(known, ours) ? known : null;
  }
  localStorage.setItem(ASKED, String(Date.now()));
  const found = await newerVersion(ours).catch(() => null);
  if (found) localStorage.setItem(FOUND, found);
  else localStorage.removeItem(FOUND);
  return found;
}
