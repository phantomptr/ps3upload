import { en, type Key, t } from "./strings";

/** What the engine and the PS3 say comes in English. The sentences that people meet most are in strings.ts too, as
 *  `said_...`, word for word as the engine has them (said.test.ts looks after that): those are shown in the language of
 *  the app. Everything else stays as it came. */
const KEYS = (Object.keys(en) as Key[]).filter((k) => k.startsWith("said_"));

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SENTENCES = KEYS.map((key) => {
  const parts = en[key].split(/\{(\w+)\}/);
  const pattern = parts.map((p, i) => (i % 2 ? "(.+)" : literal(p))).join("");
  return { key, names: parts.filter((_, i) => i % 2), pattern: new RegExp(`^${pattern}$`, "s") };
  // Those without a hole first: "The connection broke: ..." must not swallow a sentence of its own.
}).sort((a, b) => a.names.length - b.names.length);

export function said(text: string): string {
  for (const { key, names, pattern } of SENTENCES) {
    const found = pattern.exec(text);
    // One can be inside another: "The PS3 did not answer in time. Trying again..."
    if (found) return t(key, Object.fromEntries(names.map((n, i) => [n, said(found[i + 1]!)])));
  }
  return text;
}

/** The same for an answer of the engine, or a list of them. */
export function inWords<T>(answer: T): T {
  if (Array.isArray(answer)) return answer.map(inWords) as T;
  if (!answer || typeof answer !== "object") return answer;
  const next = { ...answer } as Record<string, unknown>;
  for (const field of ["error", "message"]) {
    if (typeof next[field] === "string") next[field] = said(next[field]);
  }
  return next as T;
}
