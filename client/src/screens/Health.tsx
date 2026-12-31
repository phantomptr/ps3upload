import { ChevronRight, CircleAlert, CircleCheck, HeartPulse as Icon, Info, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type AutoSave, type Console, type Leftover, type Status } from "../api";
import { size } from "../format";
import { href, type Screen } from "../nav";
import type { Live } from "../status";
import { SpeedCard } from "../SpeedCard";
import { t } from "../strings";
import { ActionError, Button, IconButton, Notice, Page, Skeletons, Spinner, useAction } from "../ui";

export interface Finding {
  /** `tip`: nothing is wrong, but it could be better. */
  tone: "good" | "warn" | "bad" | "tip";
  title: string;
  body?: string;
  /** Where to do something about it. */
  to?: Screen;
  /** Or what does it at once. */
  does?: "smart" | "clock" | "look_after";
}

const GB = 1e9;
/** So warm a PS3 works, but not for years. The PS3 itself turns off somewhat above the second one. */
const WARM = 75;
const HOT = 82;

/** What the PS3 says about itself, in words, the worst first. */
export function findings(status: Status, auto: AutoSave | null | undefined, left: Leftover[] | null): Finding[] {
  const all: Finding[] = [];
  const { cpu_c, rsx_c, fan_percent } = status.sensors;
  const warmest = Math.max(cpu_c ?? 0, rsx_c ?? 0);
  if (warmest > 0) {
    const values = { degrees: warmest, fan: fan_percent ?? "–" };
    const smart = status.fan?.choice === "auto" ? ({ does: "smart" } as const) : {};
    const advice = !status.fan ? t("cool_warm_cannot") : smart.does ? t("health_warm_body") : t("cool_warm_already");
    all.push(
      warmest >= HOT
        ? { tone: "bad", title: t("health_hot", values), body: t("health_hot_body"), to: "console", ...smart }
        : warmest >= WARM
          ? { tone: "warn", title: t("health_warm", values), body: advice, to: "console", ...smart }
          : { tone: "good", title: t("health_cool", values) },
    );
  }
  const drive = status.volumes.find((v) => v.path === "/dev_hdd0");
  if (drive) {
    const free = { size: size(drive.free) };
    all.push(
      drive.free < 2 * GB
        ? { tone: "bad", title: t("health_full", free), body: t("health_full_body"), to: "storage" }
        : drive.free < 10 * GB
          ? { tone: "warn", title: t("health_full", free), body: t("health_full_body"), to: "storage" }
          : { tone: "good", title: t("health_room", free) },
    );
  }
  if (status.clock) {
    const { state, minutes } = status.clock;
    if (state === "lost") all.push({ tone: "warn", title: t("clock_lost"), body: t("clock_battery"), to: "console", does: "look_after" });
    else if (state === "off") all.push({ tone: minutes > 5 ? "warn" : "tip", title: t("health_clock", { minutes }), body: t("health_clock_body"), to: "console", does: "clock" });
    else if (state === "zone") all.push({ tone: "tip", title: t("clock_zone"), body: t("clock_zone_body", { minutes }), to: "console" });
    else if (state === "elsewhere") all.push({ tone: "tip", title: t("clock_elsewhere"), body: t("clock_elsewhere_body", { minutes }), to: "console" });
    else if (state === "right" && !status.clock.mended) all.push({ tone: "good", title: t("health_clock_good") });
    if (status.clock.mended) all.push({ tone: "tip", title: t("clock_mended"), body: t("clock_battery"), to: "console" });
    if (status.clock.ended) all.push({ tone: "warn", title: t("clock_ended"), body: t("clock_ended_body"), to: "console" });
  }
  if (status.helper) all.push({ tone: "good", title: t("health_helper", { version: status.helper }) });
  else all.push({ tone: "warn", title: t("needs_helper"), body: t("ready_webman"), to: "help" });
  const waste = (left ?? []).reduce((sum, l) => sum + (l.size ?? 0), 0);
  if (waste > GB) all.push({ tone: "tip", title: t("health_waste", { size: size(waste) }), to: "storage" });
  if (status.starts_with_ps3 === false) all.push({ tone: "tip", title: t("health_boot"), body: t("health_boot_body"), to: "console" });
  if (auto === null) all.push({ tone: "tip", title: t("health_saves"), body: t("auto_off"), to: "saves" });
  else if (auto) {
    all.push(auto.problem ? { tone: "warn", title: t("health_saves_problem"), body: auto.problem, to: "saves" } : { tone: "good", title: t("health_saves_good") });
  }
  const order = ["bad", "warn", "tip", "good"];
  return all.sort((a, b) => order.indexOf(a.tone) - order.indexOf(b.tone));
}

const LOOK = {
  bad: { icon: CircleAlert, color: "text-(--bad)" },
  warn: { icon: CircleAlert, color: "text-(--warn)" },
  tip: { icon: Info, color: "text-(--accent)" },
  good: { icon: CircleCheck, color: "text-(--good)" },
};

const DOES = { smart: "cool_turn_on", clock: "clock_set", look_after: "clock_look_after" } as const;

/** Whether the PS3 is all right, and what to do when it is not. */
export function Health({ console, live }: { console: Console; live: Live }) {
  const [auto, setAuto] = useState<AutoSave | null | undefined>(undefined);
  const [left, setLeft] = useState<Leftover[] | null>(null);
  const [busy, setBusy] = useState(false);
  const { run, busy: doing, error } = useAction();
  const { status, problem, refresh } = live;
  useEffect(() => {
    let on = true;
    void api.autoSave(console.id).then((a) => on && setAuto(a), () => undefined);
    void api.leftovers(console.id).then((l) => on && setLeft(l), () => undefined);
    return () => {
      on = false;
    };
  }, [console.id]);
  const all = status && !problem ? findings(status, auto, left) : null;
  const wrong = all?.filter((f) => f.tone === "bad" || f.tone === "warn").length ?? 0;
  const look = async () => {
    setBusy(true);
    await refresh();
    setBusy(false);
  };
  const act = (what: keyof typeof DOES) =>
    void run(async () => {
      if (what === "smart") await api.fan(console.id, "balanced");
      else await api.setClock(console.id, { set: true, ...(what === "look_after" ? { itself: true } : {}) });
      await refresh();
    });
  return (
    <Page
      icon={Icon}
      title={t("nav_health")}
      about={t("health_about")}
      actions={
        <IconButton label={t("health_again")} disabled={busy} onClick={() => void look()}>
          {busy ? <Spinner /> : <RefreshCw size={17} />}
        </IconButton>
      }
    >
      {problem && <Notice action={<Button onClick={() => void look()}>{t("retry")}</Button>}>{`${problem.replace(/\.$/, "")}. ${t("offline_body")}`}</Notice>}
      {!all && !problem && (
        <div className="grid gap-3">
          <Skeletons count={4} className="h-16" />
        </div>
      )}
      {all && (
        <>
          <section className="card mb-4 flex items-center gap-4 p-5">
            <span className={`grid size-12 shrink-0 place-items-center rounded-full ${wrong ? "bg-(--color-warn-soft) text-(--warn)" : "bg-(--color-accent-soft) text-(--good)"}`}>
              {wrong ? <CircleAlert size={24} aria-hidden /> : <CircleCheck size={24} aria-hidden />}
            </span>
            <h2 className="text-lg font-semibold" role="status">
              {wrong ? t("health_some", { count: wrong }) : t("health_fine")}
            </h2>
          </section>
          <ul className="card divide-y divide-(--line)">
            {all.map((f) => {
              const { icon: Mark, color } = LOOK[f.tone];
              const inside = (
                <>
                  <Mark size={19} aria-hidden className={`mt-0.5 shrink-0 ${color}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{f.title}</span>
                    {f.body && <span className="mt-0.5 block text-(--muted)">{f.body}</span>}
                  </span>
                  {f.to && <ChevronRight size={17} aria-hidden className="mt-1 shrink-0 text-(--muted) rtl:rotate-180" />}
                </>
              );
              return (
                <li key={f.title} className={f.does ? "sm:flex sm:items-center" : undefined}>
                  {f.to ? (
                    <a href={href(f.to)} className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3.5 hover:bg-(--hover)">
                      {inside}
                    </a>
                  ) : (
                    <div className="flex items-start gap-3 px-4 py-3.5">{inside}</div>
                  )}
                  {f.does && (
                    <div className="px-4 pb-3.5 max-sm:ms-8 sm:py-3.5">
                      <Button busy={doing} onClick={() => act(f.does!)}>
                        {t(DOES[f.does])}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <ActionError text={error} />
          <div className="mt-6">
            <SpeedCard console={console.id} />
          </div>
        </>
      )}
    </Page>
  );
}
