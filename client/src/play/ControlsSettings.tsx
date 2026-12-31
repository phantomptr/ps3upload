import { Gamepad2, Keyboard, ListOrdered, Mouse, Smartphone, Zap } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { type Button, BUTTONS } from "../pad";
import { t } from "../strings";
import { input, pauseInput } from "./input";
import { KeySettings } from "./KeySettings";
import { MacroSettings } from "./MacroSettings";
import { MoveButtons } from "./MoveButtons";
import { buttonSign } from "./names";
import { PadSettings } from "./PadSettings";
import { Choice, LIST, Pick, Press, Section, Slider, SOFT, Switch } from "./parts";
import { type Controls, FAINTEST, ownControls, usesOwn, setControls, SHOWS, SIZES, TURBO, useControls, useCurrentGame } from "./settings";

const NOTHING = "nothing";
/** Every button, or nothing, for a list to choose from. */
const targets = () => [...BUTTONS.map((b) => [b, buttonSign(b)] as const), [NOTHING, t("ctl_none")] as const];
type Target = Button | typeof NOTHING;
const Small = ({ children }: { children: string }) => <p className={`text-xs leading-relaxed ${SOFT}`}>{children}</p>;

function ButtonSettings() {
  const id = useId();
  const { buttons, combo, turbo, rate } = useControls();
  const to = (b: Button): Target => (b in buttons ? (buttons[b] ?? NOTHING) : b);
  const set = (change: Partial<Record<Button, Target>>) => {
    const next = { ...buttons };
    for (const [from, target] of Object.entries(change) as [Button, Target][]) {
      if (target === from) delete next[from];
      else next[from] = target === NOTHING ? null : target;
    }
    setControls({ buttons: next });
  };
  const swapped = to("cross") === "circle" && to("circle") === "cross";
  return (
    <>
      <Switch label={t("ctl_swap")} checked={swapped} onChange={(on) => set(on ? { cross: "circle", circle: "cross" } : { cross: "cross", circle: "circle" })} />
      <Switch label={t("ctl_combo")} hint={t("ctl_combo_hint")} checked={combo} onChange={(combo) => setControls({ combo })} />
      <div>
        <p id={id} className="font-medium">
          {t("ctl_turbo")}
        </p>
        <Small>{t("ctl_turbo_hint")}</Small>
        <div role="group" aria-labelledby={id} dir="ltr" className="mt-2 flex flex-wrap gap-1.5">
          {BUTTONS.filter((b) => b !== "ps").map((b) => {
            const on = turbo.includes(b);
            return (
              <button
                key={b}
                type="button"
                aria-pressed={on}
                onClick={() => setControls({ turbo: on ? turbo.filter((x) => x !== b) : [...turbo, b] })}
                className="min-h-9 min-w-10 rounded-lg bg-current/10 px-2 text-sm font-medium hover:bg-current/20 aria-pressed:bg-(--color-accent-solid) aria-pressed:text-white pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              >
                {buttonSign(b)}
              </button>
            );
          })}
        </div>
      </div>
      {turbo.length > 0 && (
        <Slider label={t("ctl_rate")} value={rate} shown={`${rate}`} min={TURBO.least} max={TURBO.most} onChange={(rate) => setControls({ rate })} />
      )}
      <div>
        <Small>{t("ctl_buttons_hint")}</Small>
        <div className={`mt-1 ${LIST}`}>
          {BUTTONS.map((b) => (
            <Choice key={b} label={buttonSign(b)} value={to(b)} all={targets()} onChange={(v) => set({ [b]: v })} />
          ))}
        </div>
      </div>
      <Press disabled={!Object.keys(buttons).length} onClick={() => setControls({ buttons: {} })}>
        {t("look_reset")}
      </Press>
    </>
  );
}

function ScreenSettings() {
  const { screen } = useControls();
  const [moving, setMoving] = useState(false);
  const set = (change: Partial<Controls["screen"]>) => setControls({ screen: { ...screen, ...change } });
  return (
    <>
      <div className="space-y-1.5">
        <Pick label={t("ctl_screen")} value={screen.show} all={SHOWS.map((v) => [v, t(`ctl_show_${v}`)] as const)} onChange={(show) => set({ show })} />
        <Small>{t("ctl_show_hint")}</Small>
      </div>
      <div className="space-y-1.5">
        <p>{t("ctl_size")}</p>
        <Pick label={t("ctl_size")} value={screen.size} all={SIZES.map((v) => [v, t(`ctl_size_${v}`)] as const)} onChange={(size) => set({ size })} />
      </div>
      <Slider
        label={t("ctl_opacity")}
        value={Math.round(screen.opacity * 100)}
        shown={`${Math.round(screen.opacity * 100)} %`}
        min={FAINTEST * 100}
        max={100}
        step={5}
        onChange={(v) => set({ opacity: v / 100 })}
      />
      <Switch label={t("ctl_float")} checked={screen.float} onChange={(float) => set({ float })} />
      {"vibrate" in navigator && <Switch label={t("ctl_buzz")} checked={screen.buzz} onChange={(buzz) => set({ buzz })} />}
      <Press onClick={() => setMoving(true)}>{t("ctl_move")}</Press>
      {moving && <MoveButtons onClose={() => setMoving(false)} />}
    </>
  );
}

const hasMouse = () => "requestPointerLock" in Element.prototype && matchMedia("(any-pointer: fine)").matches;

function MouseSettings() {
  const { mouse } = useControls();
  const set = (change: Partial<Controls["mouse"]>) => setControls({ mouse: { ...mouse, ...change } });
  const button = (which: "left" | "right") => (
    <Choice label={t(`ctl_mouse_${which}`)} value={mouse[which] ?? NOTHING} all={targets()} onChange={(v) => set({ [which]: v === NOTHING ? null : v })} />
  );
  return (
    <>
      <Switch label={t("ctl_mouse_on")} hint={t("ctl_mouse_hint")} checked={mouse.on} onChange={(on) => set({ on })} />
      {input.mouseRefused && <p className="text-xs leading-relaxed font-medium">{t("ctl_mouse_refused")}</p>}
      {mouse.on && (
        <>
          <Slider
            label={t("ctl_mouse_speed")}
            value={Math.round(mouse.speed * 100)}
            shown={`${Math.round(mouse.speed * 100)} %`}
            min={20}
            max={400}
            step={10}
            onChange={(v) => set({ speed: v / 100 })}
          />
          <Switch label={t("ctl_mouse_invert")} checked={mouse.invert} onChange={(invert) => set({ invert })} />
          {button("left")}
          {button("right")}
        </>
      )}
    </>
  );
}

/** Everything about the keyboard, controllers, the on-screen controller and the mouse. In a card of a page or in a
 *  sheet over the game; while it is there, nothing is sent to the PS3. */
export function ControlsSettings() {
  const id = useId();
  useEffect(() => {
    pauseInput(id, true);
    return () => pauseInput(id, false);
  }, [id]);
  const game = useCurrentGame();
  const chosen = useControls();
  return (
    <div className="@container min-w-0 text-sm">
      {game && (
        <div className="pb-3">
          <Switch label={t("ctl_own", { game: game.title })} hint={t("ctl_own_hint")} checked={usesOwn(chosen, game.id)} onChange={ownControls} />
        </div>
      )}
      <Section icon={Gamepad2} title={t("ctl_pads")}>
        <PadSettings />
      </Section>
      <Section icon={Zap} title={t("ctl_buttons")}>
        <ButtonSettings />
      </Section>
      <Section icon={Keyboard} title={t("play_keys")}>
        <KeySettings />
      </Section>
      <Section icon={ListOrdered} title={t("macro_title")}>
        <MacroSettings />
      </Section>
      <Section icon={Smartphone} title={t("ctl_screen")}>
        <ScreenSettings />
      </Section>
      {hasMouse() && (
        <Section icon={Mouse} title={t("ctl_mouse")}>
          <MouseSettings />
        </Section>
      )}
    </div>
  );
}
