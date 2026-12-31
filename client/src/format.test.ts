import { expect, test } from "vitest";
import { baseName, duration, isTop, join, place, size, stamp, crumbsOf } from "./format";

test("sizes", () => {
  expect(size(0)).toBe("0 B");
  expect(size(999)).toBe("999 B");
  expect(size(1500)).toBe("1.5 KB");
  expect(size(999_999)).toBe("1.0 MB");
  expect(size(120_000_000_000)).toBe("120 GB");
});

test("times", () => {
  expect(duration(0)).toBe("1 s");
  expect(duration(3599)).toBe("1 h 0 min");
  expect(duration(5400)).toBe("1 h 30 min");
  expect(stamp("20261224021500")).toBe("2026-12-24 02:15");
  expect(stamp("")).toBe("");
});

test("paths", () => {
  expect(join("/", "dev_hdd0")).toBe("/dev_hdd0");
  expect(baseName("C:\\Games\\a.pkg")).toBe("a.pkg");
  expect(baseName("/a/b/")).toBe("b");
  const own = "/private/var/mobile/Containers/Data/Application/DC75D93A-3BA4/Documents";
  expect([place(own), place(`${own}/a/b.pkg`), place("/Users/me/Documents/x")]).toEqual(["PS3Upload", "PS3Upload/a/b.pkg", "/Users/me/Documents/x"]);
  expect([isTop(own), isTop(`${own}/a`), isTop("/Users/me/Documents")]).toEqual([true, false, false]);
});

test("the way to a folder", () => {
  const way = (path: string, home: string | null = null) => crumbsOf(path, home, "Home").map((c) => [c.name, c.path]);
  expect(way("/home/me/a/b", "/home/me")).toEqual([["Home", "/home/me"], ["a", "/home/me/a"], ["b", "/home/me/a/b"]]);
  expect(way("/home/me", "/home/me")).toEqual([["Home", "/home/me"]]);
  expect(way("/home/me2", "/home/me")).toEqual([["/", "/"], ["home", "/home"], ["me2", "/home/me2"]]);
  expect(way("C:\\Users\\me\\x", "C:\\Users\\me")).toEqual([["Home", "C:\\Users\\me"], ["x", "C:\\Users\\me\\x"]]);
  expect(way("D:\\Games")).toEqual([["D:\\", "D:\\"], ["Games", "D:\\Games"]]);
  expect(way("\\\\nas\\files\\a")).toEqual([["\\\\nas\\files", "\\\\nas\\files"], ["a", "\\\\nas\\files\\a"]]);
});
