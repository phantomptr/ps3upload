import { MonitorPlay, Tv } from "lucide-react";
import { useRef, useState } from "react";
import { api, type Console, errorText, type Running } from "./api";
import { mayLackVideo, type Startable } from "./library";
import { notify } from "./notices";
import { go as show } from "./nav";
import { gameStarts, leaveRemote, remote } from "./play/session";
import type { Live } from "./status";
import { t } from "./strings";
import { Button, Confirm, Dialog } from "./ui";

export interface Starter {
  /** The helper on the PS3 can start and close games. */
  can: boolean;
  /** What is being started now: its path. */
  starting: string | null;
  closing: boolean;
  start: (item: Startable) => void;
  /** The same with its picture in this window. The PS3 shows a game here only when Remote Play was open before it started. */
  startHere: (item: Startable) => void;
  /** Asks where: on the TV, or here. */
  choose: (item: Startable) => void;
  /** Closes what runs and starts it again with its picture here. Whoever calls this has asked. */
  again: (item: Startable) => Promise<void>;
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
  const [asking, setAsking] = useState<{ on: string; next: Startable | null; here: boolean; runs: Running } | null>(null);
  const running = live.status?.running ?? null;
  const [where, setWhere] = useState<Startable | null>(null);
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
  const go = async (on: string, item: Startable, here = false) => {
    setStarting((all) => ({ ...all, [on]: item.path }));
    try {
      if (here) {
        show("play");
        const why = await remote(console!);
        if (why) throw new Error(why);
      } else await leaveRemote(on);
      gameStarts();
      await api.start(on, item.path);
      tell(on, { state: "game", id: null, title: item.title });
      if (!here) notify({ tone: "good", title: t("start_done", { name: item.title }), body: t("start_done_body"), to: "play" });
    } catch (e) {
      notify({ tone: "bad", title: t("start_failed", { name: item.title }), body: errorText(e) });
    } finally {
      setStarting((all) => ({ ...all, [on]: undefined }));
    }
  };

  const ask = (item: Startable, here: boolean) => {
    if (!id || starting[id]) return;
    if (running?.state === "game") setAsking({ on: id, next: item, here, runs: running });
    else void go(id, item, here);
  };

  const preferTV = mayLackVideo(where?.id);
  const name = asking?.runs.title ?? t("now_unknown");
  return {
    can: !!running,
    starting: (id && starting[id]) || null,
    closing: !!id && !!closing[id],
    start: (item) => ask(item, false),
    startHere: (item) => mayLackVideo(item.id) ? setWhere(item) : ask(item, true),
    choose: setWhere,
    again: async (item) => {
      if (!id) return;
      await close(id, running?.id ?? null);
      void go(id, item, true);
    },
    close: () => id && running && setAsking({ on: id, next: null, here: false, runs: running }),
    dialog: where ? (
      <Dialog
        title={where.title}
        onClose={() => setWhere(null)}
        footer={
          <>
            <Button look={preferTV ? "primary" : "plain"} autoFocus={preferTV} icon={<Tv size={16} />} onClick={() => (setWhere(null), ask(where, false))}>
              {t("where_tv")}
            </Button>
            <Button look={preferTV ? "plain" : "primary"} autoFocus={!preferTV} icon={<MonitorPlay size={16} />} onClick={() => (setWhere(null), ask(where, true))}>
              {t("start_here")}
            </Button>
          </>
        }
      >
        <p className="text-(--muted)">{t(preferTV ? "play_sound_only" : "where_body")}</p>
      </Dialog>
    ) : asking && asking.on === id && (
      <Confirm
        title={asking.next ? t("start_close_ask", { name, next: asking.next.title }) : t("game_close_ask", { name })}
        body={t("start_close_body")}
        yes={t(asking.next ? "start" : "game_close")}
        onYes={async () => {
          await close(asking.on, asking.runs.id);
          if (asking.next) void go(asking.on, asking.next, asking.here);
        }}
        onClose={() => setAsking(null)}
      />
    ),
  };
}
