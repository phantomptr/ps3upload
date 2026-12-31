import { expect, test } from "vitest";
import { disabledNotice, NoticeDismissal } from "./disabledNotice";

test("a short match or a different screen cancels the pending Circle press", () => {
  const notice = new NoticeDismissal();
  expect(notice.check(0, true)).toBe(false);
  expect(notice.check(400, false)).toBe(false);
  expect(notice.check(500, true)).toBe(false);
  expect(notice.check(900, true)).toBe(false);
  expect(notice.check(1000, true)).toBe(true);
  expect(notice.check(1500, false)).toBe(false);
  expect(notice.check(3000, true)).toBe(false);
  expect(notice.check(4000, true)).toBe(false);
});

test("black frames, other sizes and a dialog without the exact heading stay manual", () => {
  const frame = new Uint8ClampedArray(720 * 480 * 4);
  expect(disabledNotice(frame, 720, 480)).toBe(false);
  expect(disabledNotice(frame, 480, 272)).toBe(false);
  for (const y of [88, 390]) frame.fill(30, y * 720 * 4, (y + 2) * 720 * 4);
  expect(disabledNotice(frame, 720, 480)).toBe(false);
});
