import { BellRing, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { type Alerts, type AlertService, api } from "./api";
import { notify } from "./notices";
import { t } from "./strings";
import { ActionError, Button, Card, Check, Dialog, Field, IconButton, useAction } from "./ui";

const NAMES: Record<AlertService, string> = { ntfy: "ntfy", discord: "Discord", telegram: "Telegram", webhook: "Webhook" };

/** Messages to a phone when something is done, stops, or gets too warm. */
export function AlertsCard() {
  const [now, setNow] = useState<Alerts | null>(null);
  const [adding, setAdding] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => void api.alerts().then((a) => setNow(a.channels ? a : null), () => undefined), []);
  if (!now) return null;
  const about = (event: keyof Alerts["events"]) => (on: boolean) => void run(async () => setNow(await api.chooseAlerts({ ...now.events, [event]: on })));
  return (
    <Card icon={BellRing} title={t("alerts_title")}>
      <p className="mb-3 text-(--muted)">{t("alerts_about")}</p>
      {now.channels.length > 0 && (
        <>
          <ul className="mb-3 divide-y divide-(--line)">
            {now.channels.map((c) => (
              <li key={c.id} className="flex items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{NAMES[c.service]}</span>
                  <span className="block truncate text-xs text-(--muted)">{c.at}</span>
                </span>
                <IconButton label={`${t("alerts_test")}: ${NAMES[c.service]}`} disabled={busy} onClick={() => void run(async () => (await api.testAlert(c.id), notify({ tone: "good", title: t("alerts_sent") })))}>
                  <Send size={17} />
                </IconButton>
                <IconButton label={`${t("delete")}: ${NAMES[c.service]}`} disabled={busy} onClick={() => void run(async () => setNow(await api.removeAlert(c.id)))}>
                  <Trash2 size={17} />
                </IconButton>
              </li>
            ))}
          </ul>
          <Check label={t("alerts_done")} checked={now.events.done} onChange={about("done")} />
          <Check label={t("alerts_failed")} checked={now.events.failed} onChange={about("failed")} />
          <Check label={t("alerts_hot")} checked={now.events.hot} onChange={about("hot")} />
        </>
      )}
      <Button className="mt-2" icon={<Plus size={16} />} onClick={() => setAdding(true)}>
        {t("alerts_add")}
      </Button>
      <ActionError text={error} />
      {adding && <Add onClose={() => setAdding(false)} onAdded={setNow} />}
    </Card>
  );
}

function Add({ onClose, onAdded }: { onClose: () => void; onAdded: (now: Alerts) => void }) {
  const [service, setService] = useState<AlertService>("ntfy");
  const [secret, setSecret] = useState("");
  const [chat, setChat] = useState("");
  const { busy, error, run } = useAction();
  const go = () =>
    run(async () => {
      onAdded(await api.addAlert(service, secret, service === "telegram" ? chat : ""));
      onClose();
    });
  return (
    <Dialog
      title={t("alerts_add")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button look="primary" busy={busy} disabled={!secret.trim() || (service === "telegram" && !chat.trim())} onClick={go}>
            {t("add")}
          </Button>
        </>
      }
    >
      <label className="mb-3 block">
        <span className="mb-1 block font-medium">{t("alerts_service")}</span>
        <select className="field" value={service} onChange={(e) => (setService(e.target.value as AlertService), setSecret(""))}>
          {Object.entries(NAMES).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p className="mb-3 text-(--muted)">{t(`alerts_${service}`)}</p>
      <Field label={t(service === "telegram" ? "alerts_token" : "address")} autoFocus autoComplete="off" spellCheck={false} dir="ltr" value={secret} onChange={(e) => setSecret(e.target.value)} />
      {service === "telegram" && <Field label={t("alerts_chat")} autoComplete="off" dir="ltr" value={chat} onChange={(e) => setChat(e.target.value)} />}
      <ActionError text={error} />
    </Dialog>
  );
}
