import { expect, test } from "vitest";
import { isNewer } from "./update";

test("only a higher number is newer", () => {
  for (const [theirs, ours] of [["v0.0.2", "0.0.1"], ["0.1.0", "0.0.9"], ["v1.0.0", "0.9.9"], ["0.0.10", "0.0.9"]] as const) {
    expect(isNewer(theirs, ours)).toBe(true);
    expect(isNewer(ours, theirs)).toBe(false);
  }
  for (const other of ["0.0.1", "", "nightly", "v0.0.2-beta", "0.2"]) {
    expect(isNewer(other, "0.0.1")).toBe(false);
  }
});
