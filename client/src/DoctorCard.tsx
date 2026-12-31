import { CircleAlert, CircleCheck, Info, Stethoscope } from "lucide-react";
import { useState } from "react";
import { api, type Finding } from "./api";
import { size } from "./format";
import { t } from "./strings";
import { ActionError, Button, Card, useAction } from "./ui";

const ICON = { ok: CircleCheck, hint: Info, bad: CircleAlert } as const;
const COLOR = { ok: "text-(--good)", hint: "text-(--accent)", bad: "text-(--bad)" } as const;
const words = ({ what, detail }: Finding) => t(`doctor_${what}`, { detail: what === "room" ? size(Number(detail)) : (detail ?? "") });

/** "Why does it not start?" */
export function DoctorCard({ console, path }: { console: string; path: string }) {
  const [found, setFound] = useState<Finding[] | null>(null);
  const { busy, error, run } = useAction();
  const look = () => run(async () => setFound(await api.checkGame(console, path)));
  const bad = found?.some((f) => f.level === "bad");
  return (
    <Card icon={Stethoscope} title={t("doctor_title")}>
      {!found ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-48 flex-1 text-(--muted)">{t("doctor_about")}</p>
          <Button busy={busy} onClick={look}>
            {t("doctor_look")}
          </Button>
        </div>
      ) : (
        <>
          <p role="status" className="mb-3 font-medium">
            {t(bad ? "doctor_found" : "doctor_nothing")}
          </p>
          <ul className="space-y-2.5">
            {found.toSorted((a, b) => ["bad", "hint", "ok"].indexOf(a.level) - ["bad", "hint", "ok"].indexOf(b.level)).map((f) => {
              const Icon = ICON[f.level];
              return (
                <li key={f.what} className="flex gap-2.5">
                  <Icon size={17} aria-hidden className={`mt-0.5 shrink-0 ${COLOR[f.level]}`} />
                  <span className={`min-w-0 [overflow-wrap:anywhere] ${f.level === "ok" ? "text-(--muted)" : ""}`}>{words(f)}</span>
                </li>
              );
            })}
          </ul>
          <Button className="mt-4" busy={busy} onClick={look}>
            {t("doctor_again")}
          </Button>
        </>
      )}
      <ActionError text={error} />
    </Card>
  );
}
