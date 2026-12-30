import { afterEach, expect, test, vi } from "vitest";
import { isNewer, newerVersion } from "./update";

afterEach(() => vi.unstubAllGlobals());

/** What each place answers: a status with JSON, or nothing at all. */
function places(github: [number, unknown] | null, sourceforge: [number, unknown] | null) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (at: string) => {
    const place = at.startsWith("https://api.github.com/") ? "github" : "sourceforge";
    asked.push(place);
    const says = place === "github" ? github : sourceforge;
    if (!says) throw new TypeError("no network");
    return new Response(JSON.stringify(says[1]), { status: says[0] });
  });
  return asked;
}

test("GitHub is asked first, and SourceForge only when it does not answer", async () => {
  let asked = places([200, { tag_name: "v0.2.0" }], [200, { version: "9.0.0" }]);
  expect(await newerVersion("0.1.0")).toBe("0.2.0");
  expect(asked).toEqual(["github"]);
  asked = places([404, {}], null);
  expect(await newerVersion("0.1.0")).toBe(null);
  expect(asked).toEqual(["github"]);
  for (const github of [null, [403, {}], [500, {}]] as const) {
    asked = places(github as [number, unknown] | null, [200, { version: "0.3.0" }]);
    expect(await newerVersion("0.1.0")).toBe("0.3.0");
    expect(await newerVersion("0.3.0")).toBe(null);
    expect(asked).toEqual(["github", "sourceforge", "github", "sourceforge"]);
  }
  places(null, null);
  await expect(newerVersion("0.1.0")).rejects.toThrow(/GitHub.*SourceForge/);
});

test("only a higher number is newer", () => {
  for (const [theirs, ours] of [["v0.0.2", "0.0.1"], ["0.1.0", "0.0.9"], ["v1.0.0", "0.9.9"], ["0.0.10", "0.0.9"]] as const) {
    expect(isNewer(theirs, ours)).toBe(true);
    expect(isNewer(ours, theirs)).toBe(false);
  }
  for (const other of ["0.0.1", "", "nightly", "v0.0.2-beta", "0.2"]) {
    expect(isNewer(other, "0.0.1")).toBe(false);
  }
});
