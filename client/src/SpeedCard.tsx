import { Gauge } from "lucide-react";
import { useState } from "react";
import { api } from "./api";
import { size } from "./format";
import { t } from "./strings";
import { ActionError, Button, Card, Metric, useAction } from "./ui";

type Speed = Awaited<ReturnType<typeof api.testSpeed>>;
const MB = 1_000_000;
/** A PS3's own Wi-Fi gives 1 to 3 MB/s. More than about 10 its drive does not take. */
const verdict = ({ up, down }: Speed) => (Math.min(up, down) < 3.5 * MB ? "speed_slow" : Math.min(up, down) < 8 * MB ? "speed_fair" : "speed_good");

/** How fast the way to the PS3 is. */
export function SpeedCard({ console }: { console: string }) {
  const [found, setFound] = useState<Speed | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Card icon={Gauge} title={t("speed_title")}>
      <p className="mb-3 text-(--muted)">{t("speed_about")}</p>
      {found && (
        <div className="mb-4 max-w-md">
          <Metric label={t("speed_up")} value={`${size(found.up)}/s`} />
          <Metric label={t("speed_down")} value={`${size(found.down)}/s`} />
          <Metric label={t("speed_answer")} value={`${Math.round(found.answer_ms)} ms`} />
          <p role="status" className="mt-3">
            {t(verdict(found))}
          </p>
        </div>
      )}
      <Button busy={busy} onClick={() => run(async () => setFound(await api.testSpeed(console)))}>
        {t(busy ? "speed_running" : found ? "doctor_again" : "speed_go")}
      </Button>
      <ActionError text={error} />
    </Card>
  );
}
