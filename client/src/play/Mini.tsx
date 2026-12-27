import { Volume2, VolumeX, X } from "lucide-react";
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../strings";
import { Spinner } from "../ui";
import { currentPlayer, showIn, stateText, useSession } from "./session";
import { savedSound, saveSound } from "./sound";

const KEY = "ps3upload.corner";
const CORNERS = ["bottom-right", "bottom-left", "top-right", "top-left"] as const;
type Corner = (typeof CORNERS)[number];
export const cornerOf = (x: number, y: number, w: number, h: number): Corner => `${y < h / 2 ? "top" : "bottom"}-${x < w / 2 ? "left" : "right"}`;
const WHERE: Record<Corner, string> = {
  "bottom-right": "right-4 bottom-24 md:bottom-12",
  "bottom-left": "left-4 bottom-24 md:bottom-12",
  "top-right": "right-4 top-[calc(var(--safe-top)+4.5rem)]",
  "top-left": "left-4 top-[calc(var(--safe-top)+4.5rem)]",
};
/** Moved less than this it was a tap. */
const SLOP = 6;

/** What plays, small, on every screen but Play. Dragged into any corner; a tap goes back to Play. */
export function Mini({ onBack }: { onBack: () => void }) {
  const { now } = useSession();
  const [hidden, setHidden] = useState(false);
  const [sound, setSound] = useState(savedSound);
  const [corner, setCorner] = useState<Corner>(() => CORNERS.find((c) => c === localStorage.getItem(KEY)) ?? "bottom-right");
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const from = useRef<DOMRect | null>(null);
  const visible = !!now && now.want !== "control" && !hidden;
  useEffect(() => (visible && host.current ? showIn(host.current) : undefined), [visible]);
  // From where it was let go into its corner.
  useLayoutEffect(() => {
    const [el, was] = [box.current, from.current];
    from.current = null;
    if (!el || !was || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = el.getBoundingClientRect();
    el.animate([{ transform: `translate(${was.left - to.left}px, ${was.top - to.top}px)` }, { transform: "none" }], { duration: 180, easing: "ease-out" });
  }, [corner]);
  if (!visible) return null;

  const quiet = sound.muted || sound.volume === 0;
  const mute = () => {
    const next = { ...sound, muted: !quiet, volume: sound.volume || 1 };
    setSound(next);
    saveSound(next);
    currentPlayer()?.setSound(next);
    currentPlayer()?.wake();
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
    if (!d.moved && Math.hypot(dx, dy) < SLOP) return;
    d.moved = true;
    e.currentTarget.style.transform = `translate(${dx}px, ${dy}px)`;
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) return onBack();
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.transform = "";
    const next = cornerOf(r.left + r.width / 2, r.top + r.height / 2, innerWidth, innerHeight);
    from.current = r;
    localStorage.setItem(KEY, next);
    if (next !== corner) return setCorner(next);
    from.current = null;
  };
  const back = t("play_mini_back", { name: now.console.name });
  const small = "grid size-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80";
  return (
    <div
      ref={box}
      role="group"
      aria-label={back}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={(e) => {
        drag.current = null;
        e.currentTarget.style.transform = "";
      }}
      className={`fixed z-40 aspect-video w-[min(20rem,44vw)] cursor-pointer touch-none overflow-hidden rounded-xl bg-black shadow-[0_10px_30px_rgba(0,0,0,0.45)] ring-1 ring-white/15 select-none ${WHERE[corner]}`}
    >
      <div ref={host} className="pointer-events-none absolute inset-0 overflow-hidden" />
      {(now.state !== "on" || !now.size) && (
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 bg-black/50 p-3 text-center text-xs text-white">
          <Spinner /> {t(now.inGame ? "play_in_game" : now.state === "on" ? "play_waiting" : stateText(now))}
        </p>
      )}
      {/* For the keyboard; the mouse and fingers take the whole window. */}
      <button type="button" onClick={onBack} aria-label={back} className="absolute inset-0 rounded-xl opacity-0 focus-visible:opacity-100 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-(--color-accent)" tabIndex={0} style={{ pointerEvents: "none" }} />
      <div className="absolute end-1.5 top-1.5 flex gap-1.5">
        <button type="button" className={small} onClick={mute} aria-pressed={quiet} aria-label={t("play_mute")} title={t("play_mute")}>
          {quiet ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
        <button type="button" className={small} onClick={() => setHidden(true)} aria-label={t("play_mini_close")} title={t("play_mini_close")}>
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
