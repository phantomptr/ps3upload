import { useRef, useState } from "react";
import { api, type Console, errorText, type Running } from "./api";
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
  /** Of which PS3: another one may be chosen before this one has answered. */
  const [starting, setStarting] = useState<Record<string, string | undefined>>({});
  const [closing, setClosing] = useState<Record<string, boolean | undefined>>({});
  /** Something runs already: it has to be closed first. `runs` is what the question named. */
  const [asking, setAsking] = useState<{ on: string; next: Startable | null; runs: Running } | null>(null);
  const running = live.status?.running ?? null;
  const id = console?.id;
  const shown = useRef({ id, live });
  shown.current = { id, live };

  /** Says it at once, unless another PS3 is shown by now. */
  const tell = (on: string, now: Running) => {
    if (shown.current.id === on) shown.current.live.change({ running: now });
  };
  const close = async (on: string, game: string | null) => {
    setClosing((all) => ({ ...all, [on]: true }));
    try {
      await api.closeGame(on, game);
      tell(on, { state: "menu", id: null, title: null });
    } finally {
      setClosing((all) => ({ ...all, [on]: false }));
      if (shown.current.id === on) void shown.current.live.refresh();
    }
  };
  const go = async (on: string, item: Startable) => {
    setStarting((all) => ({ ...all, [on]: item.path }));
    try {
      await api.start(on, item.path);
      tell(on, { state: "game", id: null, title: item.title });
      notify({ tone: "good", title: t("start_done", { name: item.title }), body: t("start_done_body"), to: "play" });
    } catch (e) {
      notify({ tone: "bad", title: t("start_failed", { name: item.title }), body: errorText(e) });
    } finally {
      setStarting((all) => ({ ...all, [on]: undefined }));
    }
  };

  const name = asking?.runs.title ?? t("now_unknown");
  return {
    can: !!running,
    starting: (id && starting[id]) || null,
    closing: !!id && !!closing[id],
    start: (item) => {
      if (!id || starting[id]) return;
      if (running?.state === "game") setAsking({ on: id, next: item, runs: running });
      else void go(id, item);
    },
    close: () => id && running && setAsking({ on: id, next: null, runs: running }),
    dialog: asking && asking.on === id && (
      <Confirm
        title={asking.next ? t("start_close_ask", { name, next: asking.next.title }) : t("game_close_ask", { name })}
        body={t("start_close_body")}
        yes={t(asking.next ? "start" : "game_close")}
        onYes={async () => {
          await close(asking.on, asking.runs.id);
          if (asking.next) void go(asking.on, asking.next);
        }}
        onClose={() => setAsking(null)}
      />
    ),
  };
}
