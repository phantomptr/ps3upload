import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type Status } from "./api";

const EVERY = 15_000;

/** When to ask again. `missed`: how many answers in a row did not come. */
export function nextLook(status: Status | null, missed: number): number {
  // One can be missed by a PS3 that is busy; the second one says that it is off. Do not wait long for that.
  if (missed === 1) return 1500;
  if (missed > 1) return EVERY;
  // Its name is known when the helper is asked a second time, 8 seconds after it first saw the game.
  if (status?.running?.state === "game" && !status.running.id) return 9000;
  if (status?.running?.state === "busy") return 4000;
  return EVERY;
}

export interface Live {
  status: Status | null;
  problem: string | null;
  light: "good" | "bad" | "idle";
  refresh: () => Promise<void>;
  change: (part: Partial<Status>) => void;
}

/** What the chosen PS3 says about itself, asked again and again while the window is seen. */
export function useStatus(console: Console | undefined): Live {
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const missed = useRef(0);
  /** What the PS3 itself said last, without what is known besides. */
  const said = useRef<Status | null>(null);
  const at = console && `${console.id} ${console.host}`;
  const latest = useRef(at);
  latest.current = at;

  const refresh = useCallback(async () => {
    if (!console) return;
    try {
      const next = await api.status(console.id);
      if (latest.current !== at) return;
      said.current = next;
      setStatus((before) => {
        // The PS3 tells a game's name only some seconds after it started; until then what we started is known.
        const known = before?.running;
        const nameless = next.running?.state === "game" && !next.running.title && known?.state === "game";
        return nameless ? { ...next, running: known } : next;
      });
      setProblem(null);
      missed.current = 0;
    } catch (e) {
      if (latest.current !== at) return;
      // A busy PS3 misses one now and then; that does not make it off.
      missed.current += 1;
      setStatus((before) => {
        if (!before || missed.current > 1) setProblem(errorText(e));
        return before;
      });
    }
    // The console's other fields do not matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  useEffect(() => {
    setStatus(null);
    setProblem(null);
    missed.current = 0;
    said.current = null;
    // The next one starts after the last one ended: a PS3 that is off takes seconds to say so.
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const loop = async () => {
      if (!document.hidden) await refresh();
      if (!stopped) timer = setTimeout(loop, nextLook(said.current, missed.current));
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [refresh]);

  // An answer that comes after another PS3 was chosen is not about that one.
  const change = useCallback(
    (part: Partial<Status>) => {
      if (latest.current === at) setStatus((before) => before && { ...before, ...part });
    },
    [at],
  );
  const light = problem ? "bad" : status ? "good" : "idle";
  return { status, problem, light, refresh, change };
}
