import { useState } from "react";
import { api, type LocalEntry } from "./api";
import { LocalPicker } from "./LocalPicker";
import { t } from "./strings";
import { ActionError, Button, Dialog, useAction } from "./ui";

/** Choose a plugin here and run it on the PS3. */
export function RunDialog({ console, onClose }: { console: string; onClose: () => void }) {
  const [chosen, setChosen] = useState<LocalEntry | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const go = useAction();
  const stop = useAction();
  const busy = go.busy || stop.busy;

  return (
    <Dialog
      title={t("run_title")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("close")}</Button>
          <Button
            busy={stop.busy}
            disabled={busy}
            onClick={() =>
              stop.run(async () => {
                setSaid(null);
                await api.run(console, null);
                setSaid(t("run_stopped"));
              })
            }
          >
            {t("run_stop")}
          </Button>
          <Button
            look="primary"
            busy={go.busy}
            disabled={busy || !chosen}
            onClick={() =>
              go.run(async () => {
                setSaid(null);
                await api.run(console, chosen!.path);
                setSaid(t("run_done", { name: chosen!.name }));
              })
            }
          >
            {t("run_go")}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-(--muted)">{t("run_body")}</p>
      <LocalPicker
        chosen={chosen ? [chosen] : []}
        // One at a time: the last one ticked.
        onChosen={(all) => setChosen(all.at(-1) ?? null)}
        filesOnly
        filter={(e) => e.name.toLowerCase().endsWith(".sprx")}
      />
      <p role="status" className="mt-3 break-words">
        {said}
      </p>
      <ActionError text={go.error ?? stop.error} />
    </Dialog>
  );
}
