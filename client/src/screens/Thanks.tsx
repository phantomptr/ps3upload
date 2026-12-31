import { Coffee, Heart, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import supporters from "../data/supporters.json";
import { t } from "../strings";
import { drawStarHeart, type StarHeart } from "../thanks/starHeart";
import "../thanks/thanksSky.css";
import { Card } from "../ui";

const KOFI = "https://ko-fi.com/B0B81S0WUA";
const { names, anonymous } = supporters;

/** A star for everyone who gave something, and their names. The same people and the same heart as in PS4Upload and PS5Upload;
 *  the list comes from there (`scripts/supporters.mjs`). */
export function Thanks() {
  const host = useRef<HTMLDivElement>(null);
  const heart = useRef<StarHeart | null>(null);
  const [paused, setPaused] = useState(false);
  const count = t("thanks_count", { n: names.length });
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (!host.current) return;
    const drawn = drawStarHeart(host.current, { names, anonymous, rest: count, still });
    heart.current = drawn;
    return () => {
      heart.current = null;
      drawn.end();
    };
  }, [count, still]);
  useEffect(() => heart.current?.pause(paused), [paused]);
  const word = t(paused ? "resume" : "pause");
  return (
    <div className="app-page">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="thanks-sky">
          <h1 className="text-[2rem] leading-tight font-bold tracking-[-0.03em] sm:text-[2.5rem]">{t("thanks_title")}</h1>
          <p className="mx-auto mt-3 max-w-2xl leading-relaxed opacity-85">{t("thanks_intro")}</p>
          <div ref={host} className="star-heart mt-4" />
          <section aria-label={t("thanks_wall")}>
            <p className="opacity-85">
              {count}
              {anonymous > 0 && ` · ${t("thanks_count_anonymous", { n: anonymous })}`}
            </p>
            <p className="mx-auto mt-1 max-w-xl opacity-85">{t("thanks_family")}</p>
            <ul
              className="thanks-names"
              onPointerOver={(e) => {
                const li = (e.target as Element).closest("li");
                if (li?.parentElement) heart.current?.light([...li.parentElement.children].indexOf(li));
              }}
              onPointerLeave={() => heart.current?.light(null)}
            >
              {names.map((name) => (
                <li key={name} dir="auto">
                  {name}
                </li>
              ))}
            </ul>
            {anonymous > 0 && <p className="mt-6">{t("thanks_anonymous", { n: anonymous })}</p>}
            <p className="mx-auto mt-3 max-w-xl text-xs opacity-75">{t("thanks_note")}</p>
          </section>
          {!still && (
            <button type="button" aria-label={word} title={word} onClick={() => setPaused(!paused)} className="absolute end-4 top-4 grid size-10 place-items-center rounded-full opacity-75 hover:bg-white/10 hover:opacity-100">
              {paused ? <Play size={16} aria-hidden /> : <Pause size={16} aria-hidden />}
            </button>
          )}
        </header>
        <Card icon={Heart} title={t("thanks_support")}>
          <div className="flex flex-wrap items-center gap-4">
            <div className="min-w-56 flex-1">
              <p>{t("thanks_kofi")}</p>
              <p className="mt-1 text-xs text-(--muted)">{t("thanks_gift")}</p>
            </div>
            <a href={KOFI} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-2 rounded-full bg-(--color-accent) px-5 font-medium text-white hover:brightness-110">
              <Coffee size={16} aria-hidden /> Ko-fi
            </a>
          </div>
        </Card>
      </div>
    </div>
  );
}
