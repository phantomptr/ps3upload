import { expect, test } from "vitest";
import { find, type Item, libraryBytes, libraryCards, runs, withParts } from "./library";

const disc: Item = {
  id: "BLES01976", title: "Minecraft", version: "01.00", group: "disc", system: "ps3", size: 3900,
  path: "/dev_hdd0/PS3ISO/Minecraft.iso", files: ["/dev_hdd0/PS3ISO/Minecraft.iso"], picture: "disc.png", modified: "",
};
const path = "/dev_hdd0/game/BLES01976";
const data: Item = { ...disc, group: "data", system: undefined, version: "01.84", path, files: [path], picture: "update.png", size: 1300, title: "Minecraft (EU)" };

test("a game and its update are one card, with the version and picture that play", () => {
  const items = [data, disc];
  const [card, ...more] = libraryCards(items);
  expect(more).toEqual([]);
  expect(card).toEqual({ ...disc, version: "01.84", picture: "update.png", orPicture: "disc.png", parts: [data] });
  expect(items).toEqual([data, disc]);
  // Deleting or copying the game does not take the update along unasked.
  expect(card!.files).toEqual([disc.path]);
  expect(withParts(card!, (i) => i.size)).toBe(5200);
  expect(withParts(card!, (i) => (i.group === "data" ? undefined : i.size))).toBeUndefined();
  // A word that only the update's title has finds no second card.
  expect(find(libraryCards(items), "EU")).toEqual([]);
});

test("data that is not newer leaves the game its version and picture", () => {
  const save = { ...data, version: null };
  expect(libraryCards([disc, save])).toEqual([{ ...disc, parts: [save] }]);
});

test("keep standalone data, other editions and separate playable copies", () => {
  const other = { ...data, id: "BLUS31426" };
  const unknown = { ...data, id: null };
  const game: Item = { ...data, group: "game", version: "02.00" };
  expect(libraryCards([data])).toEqual([data]);
  expect(libraryCards([disc, other, unknown, game, data]).map((c) => [c.group, c.id, c.parts?.length])).toEqual([
    ["disc", disc.id, 1], ["data", other.id, undefined], ["data", null, undefined], ["game", disc.id, 1],
  ]);
  expect(libraryCards([data, { ...disc, encrypted: true }])).toHaveLength(2);
});

test("two disc copies share one update and only the mounted copy runs", () => {
  const other = { ...disc, path: "/dev_usb000/PS3ISO/Minecraft.iso" };
  const cards = libraryCards([disc, data, other]);
  expect(libraryBytes(cards, (g) => g.size)).toBe(9100);
  expect(libraryBytes(cards, (g) => g.group === "data" ? undefined : g.size)).toBeUndefined();
  expect(cards.filter((g) => runs(g, {
    running: { state: "game", id: disc.id, title: disc.title },
    disc: { what: "ps3", path: other.path },
  })).map((g) => g.path)).toEqual([other.path]);
});
