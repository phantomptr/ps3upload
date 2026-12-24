/** Whether there is a newer PS3Upload. Asks GitHub for the last release, and tells it nothing. */

export const RELEASES = "https://github.com/phantomptr/ps3upload/releases";
const LATEST = "https://api.github.com/repos/phantomptr/ps3upload/releases/latest";
const DAY = 24 * 60 * 60 * 1000;
const ASKED = "ps3upload.update";

export function isNewer(theirs: string, ours: string): boolean {
  const numbers = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const [a, b] = [numbers(theirs), numbers(ours)];
  if (!a || !b) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at]! > b[at]!;
}

/** The newer version's number, or `null` when this is the newest. Throws when GitHub does not answer. */
export async function newerVersion(ours: string): Promise<string | null> {
  const response = await fetch(LATEST, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null; // no release yet
  if (!response.ok) throw new Error(`GitHub: ${response.status}`);
  const { tag_name: tag } = (await response.json()) as { tag_name?: unknown };
  return typeof tag === "string" && isNewer(tag, ours) ? tag.replace(/^v/, "") : null;
}

/** The same by itself, at most once a day, and silent when it does not work. */
export async function dailyCheck(ours: string): Promise<string | null> {
  if (Date.now() - Number(localStorage.getItem(ASKED) ?? 0) < DAY) return null;
  localStorage.setItem(ASKED, String(Date.now()));
  return newerVersion(ours).catch(() => null);
}
