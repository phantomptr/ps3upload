import { en, speak, type Words } from "./strings";

/** The languages of PS4Upload and PS5Upload, each by its own name. */
export const LANGUAGES = [
  ["en", "English"],
  ["zh-CN", "简体中文"],
  ["zh-TW", "繁體中文"],
  ["hi", "हिन्दी"],
  ["es", "Español"],
  ["ar", "العربية"],
  ["bn", "বাংলা"],
  ["pl", "Polski"],
  ["pt-BR", "Português (Brasil)"],
  ["ru", "Русский"],
  ["ja", "日本語"],
  ["de", "Deutsch"],
  ["fr", "Français"],
  ["ko", "한국어"],
  ["tr", "Türkçe"],
  ["vi", "Tiếng Việt"],
  ["id", "Bahasa Indonesia"],
  ["it", "Italiano"],
  ["th", "ไทย"],
  ["hu", "Magyar"],
  ["fa", "فارسی"],
] as const;
export type Language = (typeof LANGUAGES)[number][0];

const KEY = "ps3upload.language";
const files = import.meta.glob<{ default: Partial<Words> }>("./locales/*.json");

const known = (code: string | null) => LANGUAGES.find(([c]) => c === code)?.[0];

/** The first language of this device that the app speaks. */
export function fromDevice(wanted: readonly string[]): Language {
  for (const tag of wanted) {
    const low = tag.toLowerCase();
    if (low.startsWith("zh")) return /hant|-tw|-hk|-mo/.test(low) ? "zh-TW" : "zh-CN";
    const found = LANGUAGES.find(([c]) => c.toLowerCase() === low) ?? LANGUAGES.find(([c]) => c.split("-")[0] === low.split("-")[0]);
    if (found) return found[0];
  }
  return "en";
}

/** What was chosen in Settings; `null`: the device's own. */
export const chosenLanguage = () => known(localStorage.getItem(KEY)) ?? null;

export function chooseLanguage(code: Language | null) {
  if (code) localStorage.setItem(KEY, code);
  else localStorage.removeItem(KEY);
  // Words are read while the screens are made.
  location.reload();
}

export async function loadLanguage() {
  const code = chosenLanguage() ?? fromDevice(navigator.languages);
  const rtl = code === "ar" || code === "fa";
  // Not there: English is still a page.
  const words = code === "en" ? en : await files[`./locales/${code}.json`]?.().then((f) => f.default, () => null);
  if (!words) return;
  speak(words, rtl);
  document.documentElement.lang = code;
  document.documentElement.dir = rtl ? "rtl" : "ltr";
}
