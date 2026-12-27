/** What buttons and keys are called on the page. */
import type { Button } from "../pad";
import { t } from "../strings";
import type { Action } from "./settings";

const SIGNS: Partial<Record<Button, string>> = {
  cross: "✕", circle: "○", square: "□", triangle: "△", up: "↑", down: "↓", left: "←", right: "→",
};
const PUSH: Record<string, string> = { "x-": "←", "x+": "→", "y-": "↑", "y+": "↓" };

/** As on the controller: the same in every language. */
export const buttonSign = (b: Button) => SIGNS[b] ?? b.toUpperCase();

/** Said in full where the arrow alone could also be a stick's. */
export function actionName(a: Action): string {
  if (a === "up" || a === "down" || a === "left" || a === "right") return `${t("ctl_dpad")} ${SIGNS[a]}`;
  if (a.length !== 3 || !(a.slice(1) in PUSH)) return buttonSign(a as Button);
  return `${t(a.startsWith("l") ? "pad_left_stick" : "pad_right_stick")} ${PUSH[a.slice(1)]}`;
}

/** What is printed on the keys of this keyboard, where the browser tells (Chrome and Edge): KeyQ is an A in France. */
let printed: ReadonlyMap<string, string> | null = null;
const keyboard = (globalThis.navigator as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } } | undefined)?.keyboard;
void Promise.resolve(keyboard?.getLayoutMap?.()).then(
  (map) => (printed = map ?? null),
  () => undefined,
);

const KEYS: Record<string, string> = {
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Escape: "Esc", Backquote: "`",
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'",
  Comma: ",", Period: ".", Slash: "/",
};
export function keyName(code: string): string {
  if (code === "Space") return t("ctl_space");
  const sign = printed?.get(code);
  if (sign?.trim()) return sign.length === 1 ? sign.toUpperCase() : sign;
  return KEYS[code] ?? code.replace(/^(Key|Digit)/, "").replace(/([a-z])([A-Z0-9])/g, "$1 $2");
}
