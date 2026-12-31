import { Cpu, MessageSquare, Power, RotateCcw, Rocket, Thermometer } from "lucide-react";
import { useState } from "react";
import { api, type Console } from "../api";
import type { Live } from "../status";
import { t } from "../strings";
import { TasksCard } from "../TasksCard";
import { ActionError, Button, Card, Check, Confirm, Metric, Notice, Page, useAction } from "../ui";
import { ClockCard, Cooling } from "./Care";

const degrees = (n: number | null) => (n === null ? "–" : `${n} °C`);

export function ConsoleScreen({ console, live }: { console: Console; live: Live }) {
  const { status, problem } = live;
  const [ask, setAsk] = useState<"restart" | "shutdown" | null>(null);
  const [message, setMessage] = useState<string>(t("message_default"));
  const [shown, setShown] = useState(false);
  const notify = useAction();
  const boot = useAction();
  const commands = !problem && !!status?.web_commands;
  return (
    <Page icon={Cpu} title={t("nav_console")} about={t("console_about")}>
      {status && !problem && !status.web_commands && (
        <div className="mb-6">
          <Notice>{t("no_web")}</Notice>
        </div>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card icon={Thermometer} title={t("system")}>
          <Metric label={t("processor")} value={degrees(status?.sensors.cpu_c ?? null)} />
          <Metric label={t("graphics")} value={degrees(status?.sensors.rsx_c ?? null)} />
          <Metric
            label={t("fan")}
            value={status?.sensors.fan_percent == null ? "–" : `${status.sensors.fan_percent} %`}
          />
          <Metric label={t("firmware")} value={status?.firmware} />
          <Metric label={t("uptime")} value={status?.uptime} />
          <Metric label={t("total_time")} value={status?.runtime} />
        </Card>
        <Cooling console={console} live={live} />
        <ClockCard console={console} live={live} />
        <TasksCard console={console.id} />
        <Card icon={MessageSquare} title={t("message_label")}>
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
        </Card>
        {status && status.starts_with_ps3 !== null && (
          <Card icon={Rocket} title={t("boot_title")}>
            <Check
              label={t("boot")}
              checked={status.starts_with_ps3}
              onChange={(on) =>
                void boot.run(async () => {
                  await api.boot(console.id, on);
                  live.change({ starts_with_ps3: on });
                })
              }
            />
            <p className="mt-1 text-xs text-(--muted)">{t("boot_hint")}</p>
            <ActionError text={boot.error} />
          </Card>
        )}
        <Card icon={Power} title={t("power")}>
          <p className="mb-4 text-(--muted)">{t("power_body")}</p>
          <div className="flex flex-wrap gap-2">
            <Button icon={<RotateCcw size={16} />} disabled={!commands} onClick={() => setAsk("restart")}>
              {t("restart")}
            </Button>
            <Button icon={<Power size={16} />} disabled={!commands} onClick={() => setAsk("shutdown")}>
              {t("shutdown")}
            </Button>
          </div>
        </Card>
      </div>
      {ask && (
        <Confirm
          title={t(ask === "restart" ? "restart_ask" : "shutdown_ask")}
          body={t("power_body")}
          yes={t(ask)}
          onYes={() => api.power(console.id, ask)}
          onClose={() => setAsk(null)}
        />
      )}
    </Page>
  );
}
