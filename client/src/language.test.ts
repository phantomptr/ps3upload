import { afterEach, expect, test } from "vitest";
import { fromDevice, LANGUAGES } from "./language";
import { en, speak, t } from "./strings";

const files = import.meta.glob<{ default: Record<string, string> }>("./locales/*.json", { eager: true });
const holes = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

test("every language has a file, and every file is a language", () => {
  const names = Object.keys(files).map((f) => f.slice("./locales/".length, -".json".length));
  expect(names.sort()).toEqual(LANGUAGES.map(([c]) => c as string).filter((c) => c !== "en").sort());
});

test.each(Object.entries(files))("%s says everything", (_, { default: words }) => {
  expect(Object.keys(words).sort()).toEqual(Object.keys(en).sort());
  for (const [key, text] of Object.entries(words)) {
    expect(text.trim(), key).toBe(text);
    expect(text, key).not.toBe("");
    expect(holes(text), key).toEqual(holes(en[key as keyof typeof en]));
  }
  // Not a copy of the English one: short words may be the same.
  const long = Object.entries(en).filter(([, text]) => text.length > 40);
  expect(long.filter(([key, text]) => words[key] === text).map(([key]) => key)).toEqual([]);
});

afterEach(() => speak(en, false));
test("the language of the device", () => {
  expect(fromDevice(["de-AT", "en"])).toBe("de");
  expect(fromDevice(["pt-PT"])).toBe("pt-BR");
  expect(fromDevice(["zh-Hant-HK"])).toBe("zh-TW");
  expect(fromDevice(["zh"])).toBe("zh-CN");
  expect(fromDevice(["sv", "fr-CA"])).toBe("fr");
  expect(fromDevice(["sv"])).toBe("en");
});

test("a path keeps its direction in Arabic", () => {
  speak({ to: "إلى {path}" }, true);
  expect(t("to", { path: "/dev_hdd0" })).toBe("إلى \u2066/dev_hdd0\u2069");
  expect(t("cancel")).toBe("Cancel");
});
