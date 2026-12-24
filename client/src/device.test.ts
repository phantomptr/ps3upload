import { expect, test } from "vitest";
import { handsOver } from "./device";

test("who hands files over", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  expect(handsOver("127.0.0.1", mac)).toBe(false);
  expect(handsOver("localhost", "Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
  expect(handsOver("192.168.1.5", mac)).toBe(true);
  expect(handsOver("127.0.0.1", "Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe(true);
  expect(handsOver("127.0.0.1", "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).toBe(true);
});
