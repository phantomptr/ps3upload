import { HardDrive, PackagePlus, Play, Power, RotateCcw, Settings, Usb } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type Status } from "../api";
import { size } from "../format";
import { RunDialog } from "../RunDialog";
import { SendDialog } from "../SendDialog";
import { t } from "../strings";
import { ActionError, Button, Check, Confirm, Dialog, Notice, Spinner, useAction } from "../ui";
import { ConsoleForm } from "./ConsoleForm";

const EVERY = 20_000;
const PACKAGES = "/dev_hdd0/packages";

export function Overview({
  console,
  onConsoles,
  onSent,
  openDrive,
}: {
  console: Console;
  onConsoles: () => void;
  onSent: () => void;
  openDrive: (path: string) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<"settings" | "package" | "run" | "restart" | "shutdown" | null>(null);
  const [message, setMessage] = useState<string>(t("message_default"));
  const [shown, setShown] = useState(false);
  const notify = useAction();
  const drop = useAction();
  const boot = useAction();

  const missed = useRef(0);
  const answered = useRef(false);

  const load = useCallback(async () => {
    try {
      setStatus(await api.status(console.id));
      setProblem(null);
      missed.current = 0;
    } catch (e) {
      // A busy PS3 misses one now and then; that does not make it off.
      missed.current += 1;
      if (!answered.current || missed.current > 1) setProblem(errorText(e));
      return;
    }
    answered.current = true;
  }, [console.id]);

  useEffect(() => {
    // The next one starts after the last one ended: a PS3 that is off takes seconds to say so.
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const loop = async () => {
      if (!document.hidden) await load();
      if (!stopped) timer = setTimeout(loop, EVERY);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [load, console.host]);

  const commands = !problem && !!status?.web_commands;

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-semibold">{console.name}</h1>
          <p className="text-(--muted)">
            {console.host}
            {status?.helper && ` · PS3Upload ${status.helper}`}
            {status?.webman && ` · webMAN ${status.webman}`}
          </p>
        </div>
        <Button icon={<Settings size={16} />} onClick={() => setOpen("settings")}>
          {t("edit_ps3")}
        </Button>
      </header>

      {problem && (
        <Notice action={<Button onClick={load}>{t("retry")}</Button>}>
          <strong className="block">{t("offline")}</strong>
          <span className="text-(--muted)">
            {problem.replace(/\.$/, "")}. {t("offline_body")}
          </span>
        </Notice>
      )}
      {!status && !problem && <Spinner />}
      {status && !problem && !status.web_commands && <Notice>{t("no_web")}</Notice>}

      {status && !problem && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-4">
            <Figure label={t("processor")} value={status.sensors.cpu_c} unit="°C" warn={80} />
            <Figure label={t("graphics")} value={status.sensors.rsx_c} unit="°C" warn={80} />
            <Figure label={t("fan")} value={status.sensors.fan_percent} unit="%" />
          </div>

          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Card title={t("storage")}>
              <ul>
                {status.volumes.map((v) => (
                  <li key={v.path}>
                    <button
                      type="button"
                      className="-mx-2 flex min-h-10 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 text-left hover:bg-(--hover)"
                      onClick={() => openDrive(v.path)}
                    >
                      {v.path.startsWith("/dev_usb") ? (
                        <Usb size={18} aria-hidden />
                      ) : (
                        <HardDrive size={18} aria-hidden />
                      )}
                      <span className="flex-1">{v.path.slice(1)}</span>
                      <span className="text-(--muted)">{t("free", { size: size(v.free) })}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
            <Card title={t("system")}>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                <Row label={t("firmware")} value={status.firmware} />
                {status.webman && status.web_commands && (
                  <Row label={t("running")} value={status.game ?? t("home_menu")} />
                )}
                <Row label={t("uptime")} value={status.uptime} />
                <Row label={t("total_time")} value={status.runtime} />
              </dl>
              {status.starts_with_ps3 !== null && (
                <>
                  <Check
                    label={t("boot")}
                    checked={status.starts_with_ps3}
                    onChange={(on) =>
                      void boot.run(async () => {
                        await api.boot(console.id, on);
                        setStatus({ ...status, starts_with_ps3: on });
                      })
                    }
                  />
                  <p className="mt-1 text-xs text-(--muted)">{t("boot_hint")}</p>
                  <ActionError text={boot.error} />
                </>
              )}
            </Card>
          </div>
        </>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title={t(status?.can_install === false ? "send_package_only" : "send_package")}>
          <p className="mb-4 text-(--muted)">
            {t(
              status?.can_install === false
                ? "send_package_only_body"
                : status?.helper
                  ? "send_package_stream_body"
                  : "send_package_body",
            )}
          </p>
          <Button
            look="primary"
            icon={<PackagePlus size={16} />}
            onClick={() => setOpen("package")}
          >
            {t("choose_package")}
          </Button>
        </Card>
        <Card title={t("message_label")}>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setShown(false);
              void notify.run(async () => {
                await api.notify(console.id, message);
                setShown(true);
              });
            }}
          >
            <input
              className="field"
              aria-label={t("message_label")}
              maxLength={150}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <Button type="submit" busy={notify.busy} disabled={!commands || !message.trim()}>
              {t("message_send")}
            </Button>
          </form>
          <p className="mt-2 text-xs text-(--muted)" role="status">
            {shown ? t("message_sent") : t("message_hint")}
          </p>
          <ActionError text={notify.error} />
          <div className="mt-4 flex flex-wrap gap-2 border-t border-(--line) pt-4">
            <Button
              icon={<RotateCcw size={16} />}
              disabled={!commands}
              onClick={() => setOpen("restart")}
            >
              {t("restart")}
            </Button>
            <Button
              icon={<Power size={16} />}
              disabled={!commands}
              onClick={() => setOpen("shutdown")}
            >
              {t("shutdown")}
            </Button>
          </div>
        </Card>
      </div>

      {status?.helper && !problem && (
        <Card title={t("run_card")}>
          <p className="mb-4 text-(--muted)">{t("run_card_body")}</p>
          <Button icon={<Play size={16} />} onClick={() => setOpen("run")}>
            {t("run_choose")}
          </Button>
        </Card>
      )}

      {open === "run" && <RunDialog console={console.id} onClose={() => setOpen(null)} />}
      {open === "package" && (
        <SendDialog
          console={console.id}
          into={PACKAGES}
          packages
          canInstall={status?.can_install !== false}
          onClose={() => setOpen(null)}
          onSent={onSent}
        />
      )}
      {(open === "restart" || open === "shutdown") && (
        <Confirm
          title={t(open === "restart" ? "restart_ask" : "shutdown_ask")}
          body={t("power_body")}
          yes={t(open)}
          onYes={() => api.power(console.id, open)}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "settings" && (
        <Dialog
          title={t("edit_ps3")}
          onClose={() => setOpen(null)}
          footer={
            <Button
              look="danger"
              busy={drop.busy}
              onClick={() =>
                drop.run(async () => {
                  await api.removeConsole(console.id);
                  onConsoles();
                })
              }
            >
              {t("remove_ps3")}
            </Button>
          }
        >
          <ConsoleForm
            console={console}
            onCancel={() => setOpen(null)}
            onSaved={() => {
              setOpen(null);
              onConsoles();
            }}
          />
          <ActionError text={drop.error} />
        </Dialog>
      )}
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Figure({
  label,
  value,
  unit,
  warn = Infinity,
}: {
  label: string;
  value: number | null;
  unit: string;
  warn?: number;
}) {
  const hot = value !== null && value >= warn;
  return (
    <div className="card p-4">
      <div className="text-(--muted)">{label}</div>
      <div className={`text-3xl font-semibold tabular-nums ${hot ? "text-(--bad)" : ""}`}>
        {value === null ? "–" : `${value}${unit}`}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <>
      <dt className="text-(--muted)">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
}
