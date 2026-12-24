import { Boxes, Play, Square } from "lucide-react";
import { useState } from "react";
import { api, type Console, type LocalEntry } from "../api";
import { LocalPicker } from "../LocalPicker";
import type { Live } from "../status";
import { t } from "../strings";
import { ActionError, Button, Card, Notice, Page, useAction } from "../ui";

/** Runs somebody's own plugin on the PS3. */
export function Payloads({ console, live }: { console: Console; live: Live }) {
  const [chosen, setChosen] = useState<LocalEntry | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const go = useAction();
  const stop = useAction();
  const off = !live.status?.helper || !!live.problem || go.busy || stop.busy;
  return (
    <Page icon={Boxes} title={t("nav_payloads")} about={t("run_about")}>
      {live.status && !live.status.helper && (
        <div className="mb-6">
          <Notice>{t("run_needs")}</Notice>
        </div>
      )}
      <Card icon={Boxes} title={t("run_title")}>
        <p className="mb-3 text-(--muted)">{t("run_body")}</p>
        <LocalPicker
          chosen={chosen ? [chosen] : []}
          // One at a time: the last one ticked.
          onChosen={(all) => setChosen(all.at(-1) ?? null)}
          filesOnly
          filter={(e) => e.name.toLowerCase().endsWith(".sprx")}
        />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            look="primary"
            icon={<Play size={16} />}
            busy={go.busy}
            disabled={off || !chosen}
            onClick={() =>
              go.run(async () => {
                setSaid(null);
                await api.run(console.id, chosen!.path);
                setSaid(t("run_done", { name: chosen!.name }));
              })
            }
          >
            {t("run_go")}
          </Button>
          <Button
            icon={<Square size={16} />}
            busy={stop.busy}
            disabled={off}
            onClick={() =>
              stop.run(async () => {
                setSaid(null);
                await api.run(console.id, null);
                setSaid(t("run_stopped"));
              })
            }
          >
            {t("run_stop")}
          </Button>
          <p role="status" className="min-w-0 break-words text-(--good)">
            {said}
          </p>
        </div>
        <ActionError text={go.error ?? stop.error} />
      </Card>
    </Page>
  );
}
