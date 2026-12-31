import { Check, ListChecks } from "lucide-react";
import type { ReactNode } from "react";
import type { RemotePairing } from "../api";
import { href } from "../nav";
import type { Live } from "../status";
import { t } from "../strings";
import { Button, Card } from "../ui";

const SEEN = "ps3upload.play.seen";
/** Remote Play showed a picture on this device once. */
export const sawPicture = () => localStorage.setItem(SEEN, "1");

/** What is still to be done before the first game, until it was done once. */
export function SetUp({ live, pairing, onPair }: { live: Live; pairing: RemotePairing | null; onPair: () => void }) {
  if (localStorage.getItem(SEEN) === "1") return null;
  const { status, problem } = live;
  const up = !!status && !problem;
  const steps: { done: boolean; title: string; more: ReactNode }[] = [
    { done: up, title: t("setup_there"), more: <a className="text-(--accent) underline" href={href("connection")}>{t("home_manage")}</a> },
    { done: up && !!status.helper, title: t("setup_helper"), more: t("setup_helper_how") },
    {
      done: !!pairing?.paired,
      title: t("setup_pair"),
      more: pairing?.free ? <Button onClick={onPair}>{t("pair_go")}</Button> : t(pairing && pairing.missing > 0 ? "pair_no_places" : "setup_pair_how"),
    },
    { done: false, title: t("setup_first"), more: t("setup_first_how") },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <Card icon={ListChecks} title={t("setup_title", { done: steps.filter((s) => s.done).length, all: steps.length })}>
      <ol className="space-y-3">
        {steps.map((s, n) => (
          <li key={s.title} className="flex gap-3" aria-current={n === next ? "step" : undefined}>
            <span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${s.done ? "bg-(--good) text-white dark:text-black" : n === next ? "bg-(--color-accent-solid) text-white" : "bg-(--color-surface-3) text-(--muted)"}`}>
              {s.done ? <Check size={14} aria-label={t("st_done")} /> : n + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={s.done ? "text-(--muted)" : "font-medium"}>{s.title}</p>
              {n === next && <div className="mt-1 text-sm text-(--muted)">{s.more}</div>}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
