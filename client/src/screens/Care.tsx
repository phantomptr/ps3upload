import { Clock as ClockIcon, Fan as FanIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { api, type Console, type FanChoice } from "../api";
import { clockState } from "../care";
import type { Live } from "../status";
import { t } from "../strings";
import { ActionError, Button, Card, Check, Metric, Notice, useAction } from "../ui";

const SMART = ["quiet", "balanced", "cool"] as const;
const DEGREES = ["60", "65", "70", "75"] as const;
type Way = "auto" | "smart" | "below";
const wayOf = (c: FanChoice): Way => (c === "auto" ? "auto" : (SMART as readonly string[]).includes(c) ? "smart" : "below");

const Hint = ({ children }: { children: ReactNode }) => <p className="mt-1 text-xs text-(--muted)">{children}</p>;

export function Cooling({ console, live }: { console: Console; live: Live }) {
  const { run, busy, error } = useAction();
  const group = useId();
  // The PS3 may take some seconds: Cobra lets nobody interrupt it when it has just begun.
  const [chosen, setChosen] = useState<FanChoice | null>(null);
  const { status, problem } = live;
  if (!status?.helper) return null;
  const { fan, sensors } = status;
  if (!fan) {
    return (
      <Card icon={FanIcon} title={t("cool_title")}>
        <p className="text-(--muted)">{t("cool_cannot")}</p>
      </Card>
    );
  }
  const warmest = Math.max(sensors.cpu_c ?? 0, sensors.rsx_c ?? 0);
  const choice = chosen ?? fan.choice;
  const way = wayOf(choice);
  const choose = (next: FanChoice) => {
    setChosen(next);
    void run(async () => {
      live.change({ fan: (await api.fan(console.id, next)).fan });
      await live.refresh();
    }).finally(() => setChosen(null));
  };
  const ways: { is: Way; label: string; hint: string; first: FanChoice }[] = [
    { is: "auto", label: t("fan_auto"), hint: t("cool_auto_hint"), first: "auto" },
    { is: "smart", label: t("cool_smart"), hint: t("cool_smart_hint"), first: "balanced" },
    { is: "below", label: t("fan_target"), hint: t("cool_below_hint"), first: "65" },
  ];
  return (
    <Card icon={FanIcon} title={t("cool_title")}>
      <p className="mb-3" role="status">
        <span className="font-medium">{t("cool_now", { degrees: warmest || "–", fan: sensors.fan_percent ?? "–" })}</span>{" "}
        <span className="text-(--muted)">
          {fan.holder === "ps3" ? t("cool_by_ps3") : fan.holder === "ours" ? t("cool_by_ours", { degrees: fan.keep ?? "–" }) : t("cool_by_other")}
        </span>
      </p>
      {fan.trouble && (
        <div className="mb-3">
          <Notice>{t("cool_trouble")}</Notice>
        </div>
      )}
      <fieldset disabled={busy || !!problem} className="grid gap-1">
        <legend className="sr-only">{t("cool_title")}</legend>
        {ways.map((w) => (
          <div key={w.is} className="py-1.5">
            <label className="flex min-h-8 cursor-pointer items-center gap-3">
              <input
                type="radio"
                name={group}
                className="size-4 shrink-0 accent-(--accent)"
                aria-describedby={`${group}-${w.is}`}
                checked={way === w.is}
                onChange={() => choose(w.first)}
              />
              <span className="font-medium">{w.label}</span>
            </label>
            <div className="ms-7">
              <p id={`${group}-${w.is}`} className="text-xs text-(--muted)">
                {w.hint}
              </p>
              {way === w.is && w.is !== "auto" && (
                <select className="field mt-2" aria-label={w.label} value={choice} onChange={(e) => choose(e.target.value as FanChoice)}>
                  {w.is === "smart"
                    ? SMART.map((s) => (
                        <option key={s} value={s}>
                          {t(`cool_${s}`)}
                        </option>
                      ))
                    : DEGREES.map((degrees) => (
                        <option key={degrees} value={degrees}>
                          {t("fan_degrees", { degrees })}
                        </option>
                      ))}
                </select>
              )}
            </div>
          </div>
        ))}
      </fieldset>
      <Hint>{t("cool_safe")}</Hint>
      {way !== "auto" && <Hint>{t(status.starts_with_ps3 ? "cool_stays" : "cool_stays_not")}</Hint>}
      {way === "smart" && <Hint>{t("cool_untested")}</Hint>}
      <ActionError text={error} />
    </Card>
  );
}

export function ClockCard({ console, live }: { console: Console; live: Live }) {
  const set = useAction();
  const options = useAction();
  const [done, setDone] = useState(false);
  const { status, problem } = live;
  const clock = status?.clock;
  if (!clock) return null;
  const { state, minutes } = clockState(clock);
  const shows = clock.shown === null ? null : new Date(Date.now() + clock.shown * 1000);
  const change = (what: { keep?: boolean; itself?: boolean }) =>
    void options.run(async () => {
      await api.setClock(console.id, what);
      await live.refresh();
    });
  return (
    <Card icon={ClockIcon} title={t("clock_title")}>
      {shows && (
        <Metric
          label={t("clock_shows")}
          value={shows.toLocaleString(document.documentElement.lang || undefined, { dateStyle: "medium", timeStyle: "short" })}
          tone={state === "off" || state === "lost" ? "warn" : undefined}
        />
      )}
      <p className="my-2 text-(--muted)">
        {state === "off"
          ? t("health_clock", { minutes })
          : state === "unknown"
            ? t("clock_unknown")
            : t(state === "right" ? "health_clock_good" : state === "lost" ? "clock_lost" : state === "zone" ? "clock_zone" : "clock_elsewhere")}
      </p>
      <Button
        busy={set.busy}
        disabled={!!problem || state === "unknown"}
        onClick={() => {
          setDone(false);
          void set.run(async () => {
            await api.setClock(console.id, { set: true });
            await live.refresh();
            setDone(true);
          });
        }}
      >
        {t("clock_set")}
      </Button>
      <p className="mt-2 text-xs text-(--muted)" role="status">
        {done ? t("clock_done") : t("clock_set_hint")}
      </p>
      <ActionError text={set.error} />
      <div className="mt-3">
        <Check label={t("clock_keep")} checked={clock.keep} onChange={(keep) => change({ keep })} />
        <Hint>{t("clock_keep_hint")}</Hint>
      </div>
      <div className="mt-3">
        <Check label={t("clock_itself")} checked={clock.itself} onChange={(itself) => change({ itself })} />
        <Hint>{t("clock_itself_hint")}</Hint>
        {clock.itself && status.starts_with_ps3 === false && <Hint>{t("clock_itself_start")}</Hint>}
      </div>
      <Hint>{t("cool_untested")}</Hint>
      <ActionError text={options.error} />
    </Card>
  );
}
