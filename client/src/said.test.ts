import { afterEach, expect, test } from "vitest";
import { inWords, said } from "./said";
import { en, speak } from "./strings";

const sources = import.meta.glob<string>(
  ["../../engine/crates/ps3upload-engine/src/*.rs", "../../engine/crates/ps3upload-core/src/*.rs"],
  { eager: true, query: "?raw", import: "default" },
);
/** Holes have other names there, and a long sentence goes on in the next line. */
const bare = (text: string) => text.replace(/\\\n\s*/g, "").replace(/\{\w*\}/g, "{}");

afterEach(() => speak(en, false));

test("the engine still says it in these words", () => {
  const all = Object.values(sources).map(bare).join("\n");
  expect(all.length).toBeGreaterThan(100_000);
  const ours = Object.entries(en).filter(([key]) => key.startsWith("said_"));
  expect(ours.length).toBeGreaterThan(30);
  expect(ours.filter(([, text]) => !all.includes(`"${bare(text)}`)).map(([key]) => key)).toEqual([]);
});

test("says what the engine said in the language of the app", () => {
  speak({ said_timeout: "Zeit um", said_again: "{why}. Noch einmal", said_no_space: "{drive} voll: {need}, {free}", said_broke: "Weg", said_broke_why: "Weg: {why}" }, false);
  expect(said("The PS3 did not answer in time")).toBe("Zeit um");
  expect(said("The PS3 did not answer in time. Trying again...")).toBe("Zeit um. Noch einmal");
  expect(said("Not enough space on /dev_usb000: 4.5 GB needed, 1 GB free")).toBe("/dev_usb000 voll: 4.5 GB, 1 GB");
  expect(said("The connection to the PS3 broke")).toBe("Weg");
  expect(said("The connection to the PS3 broke: reset. Trying again...")).toBe("Weg: reset. Noch einmal");
  expect(said("Something nobody translated")).toBe("Something nobody translated");
  expect(inWords([{ message: "The PS3 did not answer in time", name: "The PS3 did not answer in time" }, { message: null }])).toEqual([
    { message: "Zeit um", name: "The PS3 did not answer in time" },
    { message: null },
  ]);
});

test("in English nothing changes", () => {
  for (const [key, text] of Object.entries(en)) if (key.startsWith("said_")) expect(said(text)).toBe(text);
});
