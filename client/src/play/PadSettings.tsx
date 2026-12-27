import { type ReactNode, useCallback, useRef, useState } from "react";
import { type Button, BUTTONS, noPad, type Pad } from "../pad";
import { t } from "../strings";
import { devices, thisSystem, usualProfile } from "./controllers";
import { input } from "./input";
import { Learner, type Look, lookAt, pressOf, STEPS, type Step, withExtra } from "./learn";
import { actionName, buttonSign } from "./names";
import { Choice, Press, Slider, SOFT, useFrames } from "./parts";
import type { Source } from "./profiles";
import { controls, type DeadZones, MOST_DEAD, type OwnPad, setPad, useControls, USUAL_DEAD } from "./settings";
import { type PadInfo, usePads } from "./usePads";

const deviceOf = (pad: PadInfo) => devices().find((g) => g.index === pad.index && g.id === pad.id);
const percent = (v: number) => Math.round(v * 100);

const stepText = (s: Step) =>
  typeof s === "number" ? t((["ctl_step_lx", "ctl_step_ly", "ctl_step_rx", "ctl_step_ry"] as const)[s]) : t("ctl_step_press", { button: actionName(s) });

function Box({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-xl border border-current/25 p-3">{children}</div>;
}
const Gone = () => <p className="text-xs">{t("ctl_pad_gone")}</p>;

/** Asks for one button after the other. */
function Teach({ pad, onEnd }: { pad: PadInfo; onEnd: (saved: boolean) => void }) {
  const [learner] = useState(() => new Learner());
  const [step, setStep] = useState(0);
  const [gone, setGone] = useState(false);
  const after = () => {
    if (!learner.done) return setStep(learner.step);
    const g = deviceOf(pad);
    if (g) setPad(pad.id, { profile: learner.profile(usualProfile(g, thisSystem())) });
    onEnd(!!g);
  };
  useFrames(() => {
    if (learner.done) return;
    const g = deviceOf(pad);
    setGone(!g);
    if (g && learner.feed(lookAt(g))) after();
  });
  const go = (by: 1 | -1) => {
    learner.go(by);
    after();
  };
  return (
    <Box>
      <p className={`text-xs ${SOFT}`}>{t("ctl_step", { n: step + 1, total: STEPS.length })}</p>
      <p role="status" className="text-lg font-semibold">
        {stepText(STEPS[step]!)}
      </p>
      {gone ? <Gone /> : <p className={`text-xs ${SOFT}`}>{t("ctl_step_hint")}</p>}
      <div className="flex flex-wrap gap-2">
        <Press autoFocus onClick={() => go(1)}>
          {t("ctl_skip")}
        </Press>
        <Press disabled={step === 0} onClick={() => go(-1)}>
          {t("back")}
        </Press>
        <Press onClick={() => onEnd(false)}>{t("cancel")}</Press>
      </div>
    </Box>
  );
}

/** One more button, such as a paddle. */
function Extra({ pad, onEnd }: { pad: PadInfo; onEnd: (saved: boolean) => void }) {
  const rest = useRef<Look | null>(null);
  const [from, setFrom] = useState<Source | null>(null);
  const [as, setAs] = useState<Button>("cross");
  useFrames(() => {
    const g = from ? undefined : deviceOf(pad);
    if (!g) return;
    const now = lookAt(g);
    rest.current ??= now;
    const got = pressOf(rest.current, now);
    if (got) setFrom(got);
  });
  const save = () => {
    const g = deviceOf(pad);
    if (g && from) setPad(pad.id, { profile: withExtra(input.controllers.profile(g, controls()), as, from) });
    onEnd(!!g);
  };
  return (
    <Box>
      <div role="status">{from ? null : <p className="font-medium">{t("ctl_extra_press")}</p>}</div>
      {from && <Choice label={t("ctl_extra_as")} value={as} all={BUTTONS.map((b) => [b, buttonSign(b)] as const)} onChange={setAs} />}
      <div className="flex flex-wrap gap-2">
        {from && (
          <Press main onClick={save}>
            {t("save")}
          </Press>
        )}
        <Press autoFocus onClick={() => onEnd(false)}>
          {t("cancel")}
        </Press>
      </div>
    </Box>
  );
}

function Zones({ pad, onEnd }: { pad: PadInfo; onEnd: (saved: boolean) => void }) {
  const [zones, setZones] = useState<DeadZones>(() => controls().pads[pad.id]?.dead ?? [USUAL_DEAD, USUAL_DEAD]);
  const [reach, setReach] = useState<DeadZones | null>([0, 0]);
  useFrames(() => {
    const g = deviceOf(pad);
    const now = g ? (input.controllers.reach(g, controls()).map((v) => percent(v) / 100) as DeadZones) : null;
    setReach((before) => (before?.join() === now?.join() ? before : now));
  });
  return (
    <Box>
      <p className={`text-xs leading-relaxed ${SOFT}`}>{t("ctl_dead_hint")}</p>
      {(["pad_left_stick", "pad_right_stick"] as const).map((name, i) => {
        const [zone, now] = [zones[i]!, reach?.[i] ?? 0];
        return (
          <div key={name}>
            <Slider
              label={t(name)}
              value={percent(zone)}
              shown={`${percent(zone)} %`}
              min={0}
              max={percent(MOST_DEAD)}
              onChange={(v) => setZones(zones.map((z, n) => (n === i ? v / 100 : z)) as DeadZones)}
            />
            <div dir="ltr" aria-hidden className="relative h-1.5 overflow-hidden rounded-full bg-current/15">
              <span className="absolute inset-y-0 left-0 bg-current/25" style={{ width: `${zone * 100}%` }} />
              <span className={`absolute inset-y-0 left-0 rounded-full ${now > zone ? "bg-(--color-accent-solid)" : "bg-current/60"}`} style={{ width: `${now * 100}%` }} />
            </div>
            <p className={`mt-1 text-xs tabular-nums ${SOFT}`}>{t(now > zone ? "ctl_dead_out" : "ctl_dead_in", { now: percent(now) })}</p>
          </div>
        );
      })}
      {!reach && <Gone />}
      <div className="flex flex-wrap gap-2">
        <Press
          main
          onClick={() => {
            setPad(pad.id, { dead: zones.every((z) => z === USUAL_DEAD) ? undefined : zones });
            onEnd(true);
          }}
        >
          {t("save")}
        </Press>
        <Press autoFocus onClick={() => onEnd(false)}>
          {t("cancel")}
        </Press>
      </div>
    </Box>
  );
}

/** What the controllers press at this moment, after everything that is set here. */
function Now() {
  const [pad, setPad] = useState<Pad>(noPad);
  useFrames(() => {
    const now = input.controllers.read(devices(), controls(), performance.now());
    now.sticks = now.sticks.map((v) => Math.round(v * 20) / 20) as Pad["sticks"];
    const same = (p: Pad) => [...p.held].join() === [...now.held].join() && p.sticks.join() === now.sticks.join();
    setPad((before) => (same(before) ? before : now));
  });
  const stick = (x: number, y: number) => (
    <svg viewBox="-12 -12 24 24" className="size-9 shrink-0" aria-hidden>
      <circle r="11" fill="none" stroke="currentColor" strokeOpacity="0.35" />
      <circle cx={x * 7} cy={y * 7} r="4" fill="currentColor" />
    </svg>
  );
  return (
    <div className="flex min-h-9 items-center gap-3" role="img" aria-label={t("ctl_pad_now")}>
      <span className={`me-auto text-xs ${SOFT}`}>{t("ctl_pad_now")}</span>
      <span dir="ltr" className="flex min-w-0 flex-wrap justify-end gap-1 text-xs font-semibold">
        {[...pad.held].map((b) => (
          <span key={b} className="rounded-md bg-(--color-accent-solid) px-1.5 py-0.5 text-white">
            {buttonSign(b)}
          </span>
        ))}
      </span>
      <span dir="ltr" className="flex shrink-0 gap-1">
        {stick(pad.sticks[0], pad.sticks[1])}
        {stick(pad.sticks[2], pad.sticks[3])}
      </span>
    </div>
  );
}

const WAYS = { teach: Teach, extra: Extra, zones: Zones };

export function PadSettings() {
  const pads = usePads();
  const { pads: own } = useControls();
  const [open, setOpen] = useState<{ way: keyof typeof WAYS; pad: PadInfo } | null>(null);
  const [saved, setSaved] = useState(false);
  const show = (way: keyof typeof WAYS, pad: PadInfo) => {
    setSaved(false);
    setOpen({ way, pad });
  };
  // What was under the finger or the focus is gone: go on reading here.
  const focus = useCallback((el: HTMLElement | null) => el?.focus({ preventScroll: true }), []);
  if (open) {
    const Way = WAYS[open.way];
    return (
      <>
        <p className="font-medium break-words">{open.pad.name}</p>
        <Way
          pad={open.pad}
          onEnd={(done) => {
            setOpen(null);
            setSaved(done);
          }}
        />
      </>
    );
  }
  return (
    <>
      {saved && (
        <p ref={focus} tabIndex={-1} role="status" className="text-sm font-medium outline-none">
          {t("ctl_pad_kept")}
        </p>
      )}
      {!pads.length && <p className={SOFT}>{t(isSecureContext ? "play_pad_none" : "ctl_pads_https")}</p>}
      {pads.map((pad) => {
        const mine: OwnPad | undefined = own[pad.id];
        return (
          <div key={`${pad.index} ${pad.id}`} className="space-y-2">
            <div>
              <p className="font-medium break-words">{pad.name}</p>
              <p className={`text-xs leading-relaxed ${SOFT}`}>
                {t(mine?.profile ? "ctl_pad_saved" : pad.kind === "guess" ? "ctl_pad_guess" : "ctl_pad_good")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Press main={!mine?.profile && pad.kind === "guess"} onClick={() => show("teach", pad)}>
                {t("ctl_pad_set")}
              </Press>
              <Press onClick={() => show("extra", pad)}>{t("ctl_pad_extra")}</Press>
              <Press onClick={() => show("zones", pad)}>{t("ctl_pad_dead")}</Press>
              {mine && <Press onClick={() => setPad(pad.id, { profile: undefined, dead: undefined })}>{t("look_reset")}</Press>}
            </div>
          </div>
        );
      })}
      {pads.length > 0 && <Now />}
    </>
  );
}
