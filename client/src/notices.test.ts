import { expect, test } from "vitest";
import type { Console, Transfer } from "./api";
import { parentOf } from "./drop";
import { find, type Item, sameGame } from "./library";
import { ended } from "./notices";

const job = (id: string, status: Transfer["status"], more: Partial<Transfer> = {}) =>
  ({ id, status, kind: "upload", source: `/here/${id}.pkg`, console: "c", message: null, ...more }) as Transfer;

test("tells what ended since the last look, once", () => {
  const before = new Map([["a", "running"], ["b", "running"], ["c", "done"], ["d", "running"]] as const);
  const now = [
    job("a", "done"),
    job("b", "failed", { message: "No answer" }),
    job("c", "done"),
    job("d", "cancelled"),
    job("e", "done"), // never seen running: from another window, or before this one opened
  ];
  const notes = ended(before, now, []);
  expect(notes.map((n) => [n.tone, n.title, n.body])).toEqual([
    ["good", "a.pkg is on the PS3", undefined],
    ["bad", "b.pkg stopped", "No answer"],
  ]);
  const two = [{ id: "c", name: "Den" }, { id: "x", name: "Attic" }] as Console[];
  expect(ended(before, now, two)[0]!.body).toBe("Den");
  expect(ended(new Map(now.map((j) => [j.id, j.status])), now, [])).toEqual([]);
});

test("the folder of a dropped file, on every system", () => {
  expect(parentOf("/home/me/a.pkg")).toBe("/home/me");
  expect(parentOf("/a.pkg")).toBe("/");
  expect(parentOf("C:\\Games\\a.pkg")).toBe("C:\\Games");
  expect(parentOf("C:\\a.pkg")).toBe("C:\\");
});

test("finds games by any of their words and by ID", () => {
  const games = [
    { title: "Copper Canyon", id: "NPUB90002", group: "game" },
    { title: "Clockwork Garden", id: "NPUB90001", group: "data" },
  ] as Item[];
  expect(find(games, "canyon cop").map((g) => g.id)).toEqual(["NPUB90002"]);
  expect(find(games, "90001").map((g) => g.title)).toEqual(["Clockwork Garden"]);
  expect(find(games, " ")).toHaveLength(2);
});

test("knows what belongs to the same game", () => {
  expect(sameGame("BLES01234", "BLES01234-SAVE01")).toBe(true);
  expect(sameGame("BLES01234", "bles01234")).toBe(true);
  expect(sameGame("BLES01234", "BLES01235")).toBe(false);
  for (const none of [null, "", "BLES"]) expect(sameGame(none, "BLES01234")).toBe(false);
});
