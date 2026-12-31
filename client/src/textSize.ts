/** How large everything is, on this device. */
const KEY = "ps3upload.size";
export const SIZES = [90, 100, 112, 125, 150] as const;
export type TextSize = (typeof SIZES)[number];

export const textSize = (): TextSize => SIZES.find((s) => String(s) === localStorage.getItem(KEY)) ?? 100;

/** Everything is measured in the size of the page's letters. */
export function applyTextSize() {
  const now = textSize();
  document.documentElement.style.fontSize = now === 100 ? "" : `${now}%`;
}
export function chooseTextSize(to: TextSize) {
  localStorage.setItem(KEY, String(to));
  applyTextSize();
}
