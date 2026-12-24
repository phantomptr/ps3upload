import { useEffect, useState } from "react";
import { android } from "./device";

/** As in PS4Upload and PS5Upload. */
export const THEMES = ["system", "light", "dark", "oled", "peach"] as const;
export type Theme = (typeof THEMES)[number];

const KEY = "ps3upload.theme";
const light = matchMedia("(prefers-color-scheme: light)");

function saved(): Theme {
  const t = localStorage.getItem(KEY) as Theme | null;
  return t && THEMES.includes(t) ? t : "system";
}

function shownFor(theme: Theme): Exclude<Theme, "system"> {
  return theme === "system" ? (light.matches ? "light" : "dark") : theme;
}

export function useTheme() {
  const [theme, setTheme] = useState(saved);
  const [shown, setShown] = useState(() => shownFor(theme));
  useEffect(() => {
    const show = () => {
      const now = shownFor(theme);
      // index.css: dark is the one without an attribute.
      if (now === "dark") delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = now;
      setShown(now);
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.backgroundColor = "var(--bg)";
      android()?.bars(getComputedStyle(probe).backgroundColor, now === "dark" || now === "oled");
      probe.remove();
    };
    localStorage.setItem(KEY, theme);
    show();
    light.addEventListener("change", show);
    return () => light.removeEventListener("change", show);
  }, [theme]);
  return { theme, setTheme, dark: shown === "dark" || shown === "oled" };
}
