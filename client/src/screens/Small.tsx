import { Bug, CircleHelp, Download, Languages, Palette, RefreshCw, Settings as Gear, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Update } from "../api";
import { place } from "../format";
import { chooseLanguage, chosenLanguage, type Language, LANGUAGES } from "../language";
import { FIXED, href, SCREENS, SECTIONS } from "../nav";
import { t } from "../strings";
import { type Theme, THEMES } from "../theme";
import { AlertsCard } from "../AlertsCard";
import { LogCard } from "../LogCard";
import { chooseTextSize, SIZES, type TextSize, textSize } from "../textSize";
import { PaceCard } from "../Pace";
import { TrayCard } from "../tray";
import { ActionError, Button, Card, Page, useAction } from "../ui";
import { COPIES, newerVersion, RELEASES } from "../update";

const LINK = "text-(--accent) underline";

export function BugReport() {
  const [saved, setSaved] = useState<string | null>(null);
  const report = useAction();
  return (
    <Page icon={Bug} title={t("nav_bug_report")} about={t("report_about")}>
      <div className="flex flex-col gap-5">
        <Card icon={Bug} title={t("report_title")}>
          <p className="mb-4 max-w-3xl text-(--muted)">{t("report_body")}</p>
          <Button
            look="primary"
            busy={report.busy}
            onClick={() => report.run(async () => setSaved((await api.report()).path))}
          >
            {t("report_save")}
          </Button>
          <p role="status" className="mt-3 break-words">
            {saved && (
              <>
                {t("report_saved", { path: place(saved) })}{" "}
                <a className={LINK} href={`${RELEASES.replace("releases", "issues")}`} target="_blank" rel="noreferrer">
                  {t("report_where")}
                </a>
              </>
            )}
          </p>
          <ActionError text={report.error} />
        </Card>
        <LogCard />
        <Card icon={ShieldAlert} title={t("security_title")}>
          <p className="mb-4 max-w-3xl text-(--muted)">{t("security_body")}</p>
          <a className={LINK} href={RELEASES.replace("releases", "security/advisories/new")} target="_blank" rel="noreferrer">
            {t("security_go")}
          </a>
        </Card>
      </div>
    </Page>
  );
}

export function Settings({ theme, onTheme }: { theme: Theme; onTheme: (theme: Theme) => void }) {
  const [letters, setLetters] = useState(textSize);
  return (
    <Page icon={Gear} title={t("nav_settings")} about={t("settings_about")}>
      <div className="flex flex-col gap-5">
        <Card icon={Languages} title={t("language_title")}>
          <select
            className="field max-w-72"
            aria-label={t("language_title")}
            value={chosenLanguage() ?? ""}
            onChange={(e) => chooseLanguage((e.target.value || null) as Language | null)}
          >
            <option value="">{t("language_system")}</option>
            {LANGUAGES.map(([code, name]) => (
              <option key={code} value={code} lang={code}>
                {name}
              </option>
            ))}
          </select>
          <p className="mt-2 text-xs text-(--muted)">{t("language_note")}</p>
        </Card>
        <Card icon={Palette} title={t("theme_title")}>
          <div role="group" aria-label={t("theme_title")} className="flex flex-wrap gap-2">
            {THEMES.map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={theme === one}
                onClick={() => onTheme(one)}
                className="min-h-9 rounded-full border border-(--color-border-strong) px-4 hover:bg-(--hover) aria-pressed:border-transparent aria-pressed:bg-(--pill) aria-pressed:font-semibold"
              >
                {t(`theme_${one}`)}
              </button>
            ))}
          </div>
          <label className="mt-4 flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1">
            {t("size_title")}
            <select
              className="field w-auto! py-1!"
              value={letters}
              onChange={(e) => {
                const to = Number(e.target.value) as TextSize;
                chooseTextSize(to);
                setLetters(to);
              }}
            >
              {SIZES.map((s) => (
                <option key={s} value={s}>
                  {s} %
                </option>
              ))}
            </select>
          </label>
        </Card>
        <PaceCard />
        <AlertsCard />
        <TrayCard />
      </div>
    </Page>
  );
}

export function Help({ version, newer }: { version: string | null; newer: string | null }) {
  const [found, setFound] = useState<string | null | undefined>(newer ?? undefined);
  const look = useAction();
  const [update, setUpdate] = useState<Update | null>(null);
  const running = update?.running ?? false;
  useEffect(() => {
    const ask = () => void api.update().then(setUpdate, () => undefined);
    ask();
    if (!running) return;
    const timer = setInterval(ask, 400);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <Page icon={CircleHelp} title={t("nav_help")}>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="card flex flex-col items-start gap-4 p-5">
          <div className="flex items-center gap-4">
            <img src="/icon.svg" alt="" className="size-20" style={{ filter: "drop-shadow(var(--shadow-logo))" }} />
            <div>
              <p className="text-xl font-semibold tracking-[-0.02em]">PS3Upload</p>
              {version && <p className="text-(--muted)">{t("about_version", { version })}</p>}
            </div>
          </div>
          <p className="text-(--muted)">{t("about_body")}</p>
          <Button
            icon={<RefreshCw size={16} />}
            busy={look.busy}
            disabled={!version || running}
            onClick={() => look.run(async () => setFound(await newerVersion(version!)))}
          >
            {t("update_check")}
          </Button>
          <div role="status" className="space-y-3">
            {found === null && t("update_none")}
            {found && !running && (
              <p>
                {t("update_found", { version: found })}{" "}
                <a className={LINK} href={RELEASES} target="_blank" rel="noreferrer">
                  {t("update_get")}
                </a>
                {" · "}
                <a className={LINK} href={COPIES} target="_blank" rel="noreferrer">
                  SourceForge
                </a>
              </p>
            )}
            {found && !running && update?.can && (
              <Button
                look="primary"
                icon={<Download size={16} />}
                onClick={() => look.run(async () => setUpdate(await api.updateInstall()))}
              >
                {t("update_install", { version: found })}
              </Button>
            )}
            {running && <p>{t("update_running")}</p>}
          </div>
          {running && (
            <progress
              aria-label={t("update_running")}
              value={update!.total ? update!.done : undefined}
              max={update!.total || undefined}
            />
          )}
          {!running && <ActionError text={update?.error ? t("update_failed", { why: update.error }) : null} />}
          <ActionError text={look.error} />
        </section>
        <Card icon={CircleHelp} title={t("help_start")}>
          <ol className="list-decimal space-y-2 ps-5">
            {(["help_1", "help_2", "help_3", "help_4"] as const).map((step) => (
              <li key={step}>{t(step)}</li>
            ))}
          </ol>
          <p className="mt-4 text-(--muted)">{t("help_beeps")}</p>
        </Card>
      </div>
    </Page>
  );
}

/** Every screen, for a phone. */
export function More() {
  const groups = [{ title: null, screens: FIXED }, ...SECTIONS];
  return (
    <Page icon={SCREENS.more.icon} title={t("nav_more")} about={t("more_about")}>
      <div className="space-y-5">
        {groups.map(({ title, screens }) => (
          <section key={title ?? ""}>
            {title && (
              <h2 className="px-2 pb-2 text-[0.6875rem] font-medium tracking-[0.08em] text-(--muted) uppercase">
                {t(title)}
              </h2>
            )}
            <div className="card divide-y divide-(--line) overflow-hidden">
              {screens.map((s) => {
                const { label, icon: Icon } = SCREENS[s];
                return (
                  <a key={s} href={href(s)} className="flex min-h-12 items-center gap-3 px-4 hover:bg-(--hover)">
                    <Icon size={19} strokeWidth={1.7} aria-hidden className="text-(--accent)" />
                    {t(label)}
                  </a>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </Page>
  );
}
