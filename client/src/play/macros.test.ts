import { expect, test } from "vitest";
import type { Button } from "../pad";
import { Input } from "./input";
import { MACRO, Macros } from "./macros";
import { type Controls, readControls } from "./settings";

test("presses one after the other and lets go in between", () => {
  const macros = new Macros();
  const steps: Button[] = ["down", "down", "cross"];
  macros.start({ code: "KeyM", steps, ms: 100 }, 1000);
  const at = [0, 49, 50, 99, 100, 150, 200, 249, 250].map((ms) => macros.held(1000 + ms));
  expect(at).toEqual(["down", "down", null, null, "down", null, "cross", "cross", null]);
  expect(macros.running).toBe(true);
  expect(macros.held(1300)).toBeNull();
  expect(macros.running).toBe(false);
});

test("a key starts it, and it ends when the game loses the keys", () => {
  let time = 0;
  let controls: Controls = readControls({ macros: [{ code: "KeyM", steps: ["cross"], ms: 200 }] });
  let busy = false;
  const input = new Input({ controls: () => controls, devices: () => [], busy: () => busy, now: () => time });
  const sent: number[][] = [];
  const press = (type: string, code = "KeyM", repeat = false) =>
    input.key({ type, code, repeat, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: () => undefined });
  const rest = [...input.read()];
  expect(press("keydown")).toBe(true);
  press("keyup");
  sent.push([...input.read()]);
  expect(sent[0]).not.toEqual(rest);
  time = 100;
  // Held down it does not begin again.
  press("keydown", "KeyM", true);
  expect([...input.read()]).toEqual(rest);
  press("keydown");
  busy = true;
  input.read();
  busy = false;
  expect([...input.read()]).toEqual(rest);
  controls = readControls(null);
  expect(press("keydown")).toBe(false);
});

test("what is stored is checked", () => {
  const many = Array.from({ length: 99 }, () => "cross");
  const { macros } = readControls({
    macros: [{ code: "KeyM", steps: ["cross", "nothing", 5], ms: 1 }, { code: "KeyN", steps: [] }, { code: 5, steps: ["cross"] }, { code: "KeyM", steps: ["up"] }, { code: "KeyO", steps: many, ms: 1e9 }, null],
  });
  expect(macros).toEqual([
    { code: "KeyM", steps: ["cross"], ms: MACRO.least },
    { code: "KeyO", steps: many.slice(0, MACRO.steps), ms: MACRO.most },
  ]);
});
