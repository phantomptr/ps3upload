/** The page a phone opens to be a controller (engine: phone.rs): nothing but the pad. */
import { useCallback, useEffect, useRef, useState } from "react";
import { TouchController, useUpright } from "./Controller";
import { noPad, padState, REST } from "./pad";
import { type Key, t } from "./strings";

type State = "connecting" | "wait" | "on" | "off" | "wrong" | "full";
const SAYS: Record<Exclude<State, "on">, Key> = { connecting: "checking", wait: "phone_wait", off: "phone_over", wrong: "phone_wrong", full: "phone_full" };

const nameOf = (agent: string) => (/iPad/.test(agent) ? "iPad" : /iPhone/.test(agent) ? "iPhone" : (/Android[^;]*; ([^;)]+?)(?: Build|\)|;)/.exec(agent)?.[1] ?? (/Android/.test(agent) ? "Android" : "")));

export function PadApp() {
  const [state, setState] = useState<State>("connecting");
  const [shown, setShown] = useState<Uint8Array>(REST);
  const [touch] = useState(noPad);
  const socket = useRef<WebSocket | null>(null);
  const last = useRef("");
  const upright = useUpright();

  useEffect(() => {
    const key = location.hash.slice(1);
    let [over, timer] = [false, 0 as unknown as ReturnType<typeof setTimeout>];
    const connect = () => {
      const s = new WebSocket(`ws://${location.host}/pad/ws`);
      socket.current = s;
      s.onopen = () => s.send(JSON.stringify({ key, name: nameOf(navigator.userAgent) }));
      s.onmessage = ({ data }: MessageEvent<string>) => {
        const { type } = JSON.parse(data) as { type: State };
        last.current = "";
        setState(type);
        if (type !== "wait" && type !== "on") over = true;
      };
      s.onclose = () => {
        if (over) return;
        setState("connecting");
        timer = setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      over = true;
      clearTimeout(timer);
      socket.current?.close();
    };
  }, []);

  const tell = useCallback(() => {
    const now = padState(touch);
    if (now.join() === last.current) return;
    last.current = now.join();
    setShown(now);
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(now);
  }, [touch]);
  // A finger that is let go while the page is hidden is never heard of.
  useEffect(() => {
    const away = () => {
      if (!document.hidden) return;
      Object.assign(touch, noPad());
      tell();
    };
    document.addEventListener("visibilitychange", away);
    return () => document.removeEventListener("visibilitychange", away);
  }, [touch, tell]);

  return (
    <main className="fixed inset-0 touch-none overflow-hidden bg-[#0b0d12] text-white select-none">
      {state === "on" ? (
        <TouchController state={shown} touch={touch} tell={tell} off={false} layout={upright ? "under" : "over"} top="25dvh" onMenu={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())?.catch(() => undefined)} />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
          <img src="/icon.svg" alt="" className="size-20" />
          <p role="status" className="max-w-sm text-lg">
            {t(SAYS[state])}
          </p>
          {(state === "off" || state === "full") && (
            <button type="button" onClick={() => location.reload()} className="min-h-11 rounded-full bg-white px-6 font-semibold text-black">
              {t("retry")}
            </button>
          )}
        </div>
      )}
    </main>
  );
}
