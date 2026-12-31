import { expect, test } from "vitest";
import { libraryCards, type Item, plays } from "./library";

const disc: Item = {
  id: "BLES01976", title: "Minecraft", version: "01.00", group: "disc", system: "ps3",
  path: "/dev_hdd0/PS3ISO/Minecraft.iso", files: ["/dev_hdd0/PS3ISO/Minecraft.iso"], picture: "", modified: "",
};
const path = "/dev_hdd0/game/BLES01976";
const data: Item = { ...disc, group: "data", system: undefined, version: "01.84", path, files: [path] };

test("Minecraft has one playable card while its update stays separate on disk", () => {
  const items = [data, disc];
  expect(libraryCards(items)).toEqual([disc]);
  expect(items).toEqual([data, disc]);
  expect(disc.files).toEqual([disc.path]);
});

test("keep standalone data, other editions and separate playable copies", () => {
  const other = { ...data, id: "BLUS31426" };
  const unknown = { ...data, id: null };
  const game: Item = { ...data, group: "game" };
  expect(libraryCards([data])).toEqual([data]);
  expect(libraryCards([disc, other, unknown, game, data])).toEqual([disc, other, unknown, game]);
  expect(libraryCards([data, { ...disc, encrypted: true }])).toHaveLength(2);
});

test("the version that plays is that of the update", () => {
  expect(plays(disc, [data, disc])).toBe("01.84");
  expect(plays(data, [data, disc])).toBe("01.84");
  expect(plays(disc, [disc, { ...data, version: null }, { ...data, id: "BLUS31426", version: "02.00" }])).toBe("01.00");
  expect(plays({ ...disc, version: null }, [disc])).toBeNull();
});
