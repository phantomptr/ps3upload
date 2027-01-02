import { Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { BUTTONS } from "../pad";
import { t } from "../strings";
import { useNextKey } from "./KeySettings";
import { MACRO, type Macro } from "./macros";
import { buttonSign, keyName } from "./names";
import { Press, Slider, SOFT } from "./parts";
import { setControls, useControls } from "./settings";

const FIELD = "rounded-xl bg-current/5 p-3";

/** Keys that press several buttons, one after the other. */
export function MacroSettings() {
  const { macros } = useControls();
  const [next, setNext] = useState<Macro | null>(null);
  /** The one that is being changed: it goes when the new one comes. */
  const [was, setWas] = useState<Macro | null>(null);
  const [asks, setAsks] = useState(false);
  useNextKey(asks, (code) => {
    if (code && next) setNext({ ...next, code });
    setAsks(false);
  });
  const keep = () => {
    if (!next) return;
    setControls({ macros: [...macros.filter((m) => m.code !== next.code && m !== was), next] });
    setNext(null);
    setWas(null);
  };
  return (
    <>
      <p className={`text-xs leading-relaxed ${SOFT}`}>{t("macro_about")}</p>
      {macros.map((m) => (
        <div key={m.code} className={`flex items-center gap-3 ${FIELD}`}>
          <kbd dir="ltr" className="shrink-0 rounded-md border border-current/25 bg-current/10 px-1.5 py-0.5 font-mono text-[0.6875rem]">
            {keyName(m.code)}
          </kbd>
          <button type="button" dir="ltr" className="min-h-9 min-w-0 flex-1 truncate text-start" title={t("macro_edit")} onClick={() => (setNext(m), setWas(m))}>
            {m.steps.map(buttonSign).join("  ")}
          </button>
          <button type="button" aria-label={`${t("delete")}: ${keyName(m.code)}`} className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-current/10" onClick={() => setControls({ macros: macros.filter((x) => x !== m) })}>
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      {next ? (
        <div className={`space-y-3 ${FIELD}`}>
          <p className="flex min-h-9 items-center justify-between gap-3">
            {t("macro_key")}
            <button type="button" className="min-h-9 rounded-lg bg-current/10 px-3 font-mono text-xs hover:bg-current/20" onClick={() => setAsks(!asks)} onBlur={() => setAsks(false)}>
              {asks ? t("ctl_key_press") : next.code ? keyName(next.code) : t("macro_choose")}
            </button>
          </p>
          <div className="flex items-start gap-2">
            <p dir="ltr" aria-label={t("macro_steps")} role="status" className="min-h-9 min-w-0 flex-1 rounded-lg bg-current/10 px-2.5 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]">
              {next.steps.map(buttonSign).join("  ") || <span className={SOFT}>{t("macro_press")}</span>}
            </p>
            <button type="button" aria-label={t("macro_undo")} title={t("macro_undo")} disabled={!next.steps.length} className="grid size-9 shrink-0 place-items-center rounded-lg bg-current/10 hover:bg-current/20 disabled:opacity-40" onClick={() => setNext({ ...next, steps: next.steps.slice(0, -1) })}>
              <Undo2 size={15} />
            </button>
          </div>
          <div dir="ltr" className="flex flex-wrap gap-1.5">
            {BUTTONS.filter((b) => b !== "ps").map((b) => (
              <button key={b} type="button" disabled={next.steps.length >= MACRO.steps} onClick={() => setNext({ ...next, steps: [...next.steps, b] })} className="min-h-9 min-w-10 rounded-lg bg-current/10 px-2 text-sm font-medium hover:bg-current/20 disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:min-w-11">
                {buttonSign(b)}
              </button>
            ))}
          </div>
          <Slider label={t("macro_pace")} value={next.ms} shown={`${next.ms} ms`} min={MACRO.least} max={MACRO.most} step={10} onChange={(ms) => setNext({ ...next, ms })} />
          <div className="flex gap-2">
            <Press disabled={!next.code || !next.steps.length} onClick={keep}>
              {t("macro_keep")}
            </Press>
            <Press onClick={() => (setNext(null), setWas(null))}>{t("cancel")}</Press>
          </div>
        </div>
      ) : (
        <Press disabled={macros.length >= MACRO.all} onClick={() => (setWas(null), setNext({ code: "", steps: [], ms: MACRO.usual }))}>
          {t("macro_new")}
        </Press>
      )}
    </>
  );
}
