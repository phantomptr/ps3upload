import { Gauge } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Pace } from "./api";
import { t } from "./strings";
import { ActionError, Card, Check, useAction } from "./ui";

const MB = 1_000_000;
const LIMITS = [0.5, 1, 1.5, 2, 5, 10];

function usePace() {
  const [pace, setPace] = useState<Pace | null>(null);
  const { error, run } = useAction();
  useEffect(() => void api.pace().then(setPace, () => undefined), []);
  const choose = useCallback((next: Pace) => void run(async () => setPace(await api.setPace(next))), [run]);
  return { pace, choose, error };
}

function Limit({ pace, choose }: { pace: Pace; choose: (next: Pace) => void }) {
  const now = pace.limit ? pace.limit / MB : 0;
  // Somebody may have chosen another one through the API.
  const all = now && !LIMITS.includes(now) ? [...LIMITS, now].toSorted((a, b) => a - b) : LIMITS;
  return (
    <label className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1">
      {t("pace_limit")}
      <select className="field w-auto! py-1!" value={now} onChange={(e) => choose({ ...pace, limit: Number(e.target.value) * MB || null })}>
        <option value={0}>{t("pace_none")}</option>
        {all.map((mb) => (
          <option key={mb} value={mb}>
            {mb.toLocaleString(document.documentElement.lang || undefined)} MB/s
          </option>
        ))}
      </select>
    </label>
  );
}

/** In Settings. */
export function PaceCard() {
  const { pace, choose, error } = usePace();
  if (!pace) return null;
  return (
    <Card icon={Gauge} title={t("pace_title")}>
      <Limit pace={pace} choose={choose} />
      <p className="mb-3 text-xs text-(--muted)">{t("pace_about")}</p>
      <Check label={t("pace_awake")} checked={pace.awake} onChange={(awake) => choose({ ...pace, awake })} />
      <ActionError text={error} />
    </Card>
  );
}

/** Over what is being sent to one PS3. `limits`: with the speed limit, which is for all of them. `name`: when there are several. */
export function PaceBar({ console, name, coming, limits }: { console: string; name?: string; coming: boolean; limits: boolean }) {
  const { pace, choose, error } = usePace();
  const [off, setOff] = useState(false);
  const { error: offError, run } = useAction();
  useEffect(() => void api.offWhenDone(console).then((now) => setOff(now.on), () => undefined), [console, coming]);
  // After the last transfer only what can still be called off.
  if (!pace || (!coming && !off)) return null;
  return (
    <section className="card mb-5 px-4 py-2" aria-label={t("pace_title")}>
      <div className="flex flex-wrap items-center gap-x-8">
        {limits && <Limit pace={pace} choose={choose} />}
        <Check label={name ? `${name}: ${t("pace_off")}` : t("pace_off")} checked={off} onChange={(on) => void run(async () => setOff((await api.setOffWhenDone(console, on)).on))} />
      </div>
      {off && <p className="pb-1 text-xs text-(--muted)">{t("pace_off_about")}</p>}
      <ActionError text={error ?? offError} />
    </section>
  );
}
