import { AlarmClock, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Task } from "./api";
import { t } from "./strings";
import { ActionError, Button, Card, IconButton, useAction } from "./ui";

const WHATS = ["send", "backup", "off"] as const;
const clock = (at: number) => `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
const lang = () => document.documentElement.lang || undefined;
/** The 5th of January 1970 was a Monday. */
const dayName = (n: number) => new Date(Date.UTC(1970, 0, 5 + n)).toLocaleDateString(lang(), { weekday: "short", timeZone: "UTC" });

/** What PS3Upload does by itself at a time of day. */
export function TasksCard({ console }: { console: string }) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [what, setWhat] = useState<Task["what"]>("send");
  const [time, setTime] = useState("01:00");
  const [days, setDays] = useState<number[]>([]);
  const { busy, error, run } = useAction();
  useEffect(() => void api.tasks(console).then((all) => Array.isArray(all) && setTasks(all), () => undefined), [console]);
  if (!tasks) return null;
  const add = () =>
    run(async () => {
      const [h, m] = time.split(":").map(Number);
      setTasks(await api.addTask(console, { what, at: h! * 60 + m!, days: days.length === 7 ? [] : days }));
      setAdding(false);
    });
  return (
    <Card icon={AlarmClock} title={t("tasks_title")}>
      <p className="mb-3 text-(--muted)">{t("tasks_about")}</p>
      {tasks.length > 0 && (
        <ul className="mb-3 divide-y divide-(--line)">
          {tasks
            .toSorted((a, b) => a.at - b.at)
            .map((x) => (
              <li key={x.id} className="flex items-center gap-3 py-1.5">
                <span className="text-lg font-semibold tabular-nums">{clock(x.at)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block">{t(`task_${x.what}`)}</span>
                  <span className="block text-xs text-(--muted)">{x.days.length ? x.days.toSorted((a, b) => a - b).map(dayName).join(", ") : t("tasks_daily")}</span>
                </span>
                <IconButton label={`${t("delete")}: ${clock(x.at)} ${t(`task_${x.what}`)}`} disabled={busy} onClick={() => void run(async () => setTasks(await api.removeTask(console, x.id)))}>
                  <Trash2 size={17} />
                </IconButton>
              </li>
            ))}
        </ul>
      )}
      {adding ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <input type="time" required className="field w-auto!" aria-label={t("tasks_time")} value={time} onChange={(e) => setTime(e.target.value)} />
            <select className="field min-w-48 flex-1" aria-label={t("tasks_what")} value={what} onChange={(e) => setWhat(e.target.value as Task["what"])}>
              {WHATS.map((w) => (
                <option key={w} value={w}>
                  {t(`task_${w}`)}
                </option>
              ))}
            </select>
          </div>
          <div role="group" aria-label={t("tasks_days")} className="flex flex-wrap gap-1.5">
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <button key={d} type="button" aria-pressed={days.includes(d)} onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])} className="chip min-h-9 px-3 text-sm">
                {dayName(d)}
              </button>
            ))}
          </div>
          <p className="text-xs text-(--muted)">{t(days.length ? "tasks_on_days" : "tasks_daily")}</p>
          <div className="flex gap-2">
            <Button look="primary" busy={busy} disabled={!/^\d\d:\d\d/.test(time)} onClick={add}>
              {t("add")}
            </Button>
            <Button onClick={() => setAdding(false)}>{t("cancel")}</Button>
          </div>
        </div>
      ) : (
        <Button icon={<Plus size={16} />} onClick={() => setAdding(true)}>
          {t("tasks_add")}
        </Button>
      )}
      <ActionError text={error} />
    </Card>
  );
}
