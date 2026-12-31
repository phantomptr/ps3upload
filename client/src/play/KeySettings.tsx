import { useEffect, useState } from "react";
import { BUTTONS } from "../pad";
import { t } from "../strings";
import { actionName, keyName } from "./names";
import { LIST, Press, SOFT } from "./parts";
import { type Action, bind, type Keys, keysFor, setControls, STICK_PUSHES, useControls, USUAL_KEYS } from "./settings";

const ACTIONS: readonly Action[] = [...BUTTONS, ...STICK_PUSHES];

function Caps({ codes }: { codes: string[] }) {
  return codes.map((code) => (
    <kbd key={code} dir="ltr" className="rounded-md border border-current/25 bg-current/10 px-1.5 py-0.5 font-mono text-[0.6875rem] whitespace-nowrap">
      {keyName(code)}
    </kbd>
  ));
}

/** Which key does what, to look at. */
export function KeyList() {
  const keys = useControls().keys ?? USUAL_KEYS;
  return (
    <div className="@container">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 @md:grid-cols-2">
        {ACTIONS.map((a) => {
          const codes = keysFor(keys, a);
          return codes.length ? (
            <div key={a} className="flex min-w-0 items-center justify-between gap-2">
              <dt className="min-w-0">{actionName(a)}</dt>
              <dd className="flex shrink-0 gap-1">
                <Caps codes={codes} />
              </dd>
            </div>
          ) : null;
        })}
      </dl>
      <p className={`mt-3 text-xs leading-relaxed ${SOFT}`}>{t("ctl_keys_page")}</p>
    </div>
  );
}

/** Waits for the next key. */
export function useNextKey(on: boolean, take: (code: string | null) => void) {
  useEffect(() => {
    if (!on) return;
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (e.code === "Escape") return take(null);
      // With these the computer has shortcuts of its own, which would close the window in the middle of a game.
      if (!e.code || /^(Control|Alt|Meta|OS)/.test(e.code) || e.ctrlKey || e.metaKey || e.altKey) return;
      take(e.code);
      // Letting go of the space bar would press the button that has the focus again.
      window.addEventListener("keyup", (up) => up.preventDefault(), { capture: true, once: true });
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [on, take]);
}

export function KeySettings() {
  const own = useControls().keys;
  const keys: Keys = own ?? USUAL_KEYS;
  const [asks, setAsks] = useState<Action | null>(null);
  useNextKey(asks !== null, (code) => {
    if (code && asks) setControls({ keys: bind(keys, asks, code) });
    setAsks(null);
  });
  return (
    <>
      <p className={`text-xs leading-relaxed ${SOFT}`}>{t("ctl_keys_hint")}</p>
      <ul className={LIST}>
        {ACTIONS.map((a) => {
          const codes = keysFor(keys, a);
          const name = actionName(a);
          return (
            <li key={a} className="flex min-h-10 items-center justify-between gap-3">
              <span className="min-w-0">{name}</span>
              <button
                type="button"
                aria-label={asks === a ? t("ctl_key_press") : t("ctl_key_of", { button: name, key: codes.map(keyName).join(", ") || t("ctl_none") })}
                onClick={() => setAsks(asks === a ? null : a)}
                onBlur={() => setAsks(null)}
                className="flex min-h-9 min-w-14 shrink-0 items-center justify-end gap-1 rounded-lg px-1.5 hover:bg-current/10 pointer-coarse:min-h-11"
              >
                {asks === a ? (
                  <span className="rounded-md bg-(--color-accent-solid) px-2 py-1 text-xs font-medium text-white">{t("ctl_key_press")}</span>
                ) : codes.length ? (
                  <Caps codes={codes} />
                ) : (
                  <span className={`text-xs ${SOFT}`}>{t("ctl_none")}</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <Press disabled={!own} onClick={() => setControls({ keys: null })}>
        {t("look_reset")}
      </Press>
    </>
  );
}
