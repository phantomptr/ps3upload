import { useState } from "react";
import type { Console } from "../api";
import { type Item, libraryCards, mayLackVideo, runs, useItems } from "../library";
import type { Starter } from "../starter";
import type { Live } from "../status";
import { t } from "../strings";
import { ActionError, Button, Dialog, useAction } from "../ui";
import { start } from "./session";

/** A game runs already, and the PS3 opens Remote Play only from its menu: what can be done. */
export function GameRuns({ console, live, starter, onClose }: { console: Console; live: Live; starter: Starter; onClose: () => void }) {
  const { status } = live;
  const { items } = useItems(console.id);
  const [closing, setClosing] = useState(false);
  const { error, run } = useAction();
  const item: Item | undefined = libraryCards(items ?? []).find((g) => g.group !== "data" && runs(g, status));
  const name = status?.running?.title ?? item?.title ?? t("now_unknown");
  return (
    <Dialog
      title={t("runs_title", { name })}
      busy={closing}
      onClose={onClose}
      footer={
        <>
          <Button disabled={closing} onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button disabled={closing} onClick={() => (onClose(), start(console, "control"))}>
            {t("runs_control")}
          </Button>
          <Button
            look="danger"
            busy={closing}
            disabled={!item}
            onClick={() => {
              setClosing(true);
              void run(async () => {
                await starter.again(item!);
                onClose();
              }).finally(() => setClosing(false));
            }}
          >
            {t("runs_again")}
          </Button>
        </>
      }
    >
      <p className="text-(--muted)">{t("runs_body")}</p>
      {mayLackVideo(item?.id) && <p className="mt-2 text-(--warn)">{t("play_sound_only")}</p>}
      <p className="mt-2 font-medium">{t("runs_lost")}</p>
      <ActionError text={error} />
    </Dialog>
  );
}
