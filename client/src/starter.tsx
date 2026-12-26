import { useCallback, useState } from "react";
import { api, type Console, errorText } from "./api";
import type { Startable } from "./library";
import { notify } from "./notices";
import type { Live } from "./status";
import { t } from "./strings";
import { Confirm } from "./ui";

export interface Starter {
  /** The helper on the PS3 can start and close games. */
  can: boolean;
  /** What is being started now: its path. */
  starting: string | null;
  closing: boolean;
  start: (item: Startable) => void;
  /** Asks first. */
  close: () => void;
  dialog: React.ReactNode;
}

/** Starts and closes games on the PS3: one place for all screens, so that only one is asked for at a time. */
export function useStarter(console: Console | undefined, live: Live): Starter {
  const [starting, setStarting] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  /** Something runs already: it has to be closed first. */
  const [asking, setAsking] = useState<Startable | "close" | null>(null);
  const running = live.status?.running ?? null;
  const id = console?.id;
  const { refresh, change } = live;
  const title = running?.title ?? t("now_unknown");

  const close = useCallback(async () => {
    if (!id) return;
    setClosing(true);
    try {
      await api.closeGame(id);
      change({ running: { state: "menu", id: null, title: null } });
    } finally {
      setClosing(false);
      void refresh();
    }
  }, [id, refresh, change]);

  const go = useCallback(
    async (item: Startable) => {
      if (!id) return;
      setStarting(item.path);
      try {
        await api.start(id, item.path);
        change({ running: { state: "game", id: null, title: item.title } });
        notify({ tone: "good", title: t("start_done", { name: item.title }), body: t("start_done_body"), to: "play" });
      } catch (e) {
        notify({ tone: "bad", title: t("start_failed", { name: item.title }), body: errorText(e) });
      } finally {
        setStarting(null);
      }
    },
    [id, change],
  );

  return {
    can: !!running,
    starting,
    closing,
    start: (item) => {
      if (starting) return;
      if (running?.state === "game") setAsking(item);
      else void go(item);
    },
    close: () => setAsking("close"),
    dialog: asking && (
      <Confirm
        title={asking === "close" ? t("game_close_ask", { name: title }) : t("start_close_ask", { name: title, next: asking.title })}
        body={t("start_close_body")}
        yes={t(asking === "close" ? "game_close" : "start")}
        onYes={async () => {
          await close();
          if (asking !== "close") void go(asking);
        }}
        onClose={() => setAsking(null)}
      />
    ),
  };
}
