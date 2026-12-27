/** Small pieces of the controls' settings. They take the colour of what they stand in: a card of a page, or a dark
 *  sheet over the game. */
import { ChevronDown, type LucideIcon } from "lucide-react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useRef } from "react";

export const SOFT = "opacity-70";
/** Two columns where there is room. */
export const LIST = "grid grid-cols-1 gap-x-8 gap-y-1 @lg:grid-cols-2";

export function Section({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <details className="group border-t border-current/15 first:border-t-0">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-lg font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-current [&::-webkit-details-marker]:hidden">
        <Icon size={17} aria-hidden className="shrink-0 opacity-80" />
        <span className="min-w-0 flex-1">{title}</span>
        <ChevronDown size={17} aria-hidden className="shrink-0 opacity-60 transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pt-1 pb-5">{children}</div>
    </details>
  );
}

export function Press({ main, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { main?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex min-h-9 max-w-full items-center justify-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors disabled:opacity-40 pointer-coarse:min-h-11 ${main ? "bg-(--color-accent-solid) text-white hover:brightness-110" : "bg-current/10 hover:bg-current/20"} ${className ?? ""}`}
    />
  );
}

export function Switch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div>
      <label className="flex min-h-10 cursor-pointer items-center justify-between gap-4">
        <span className="min-w-0">{label}</span>
        <input
          type="checkbox"
          role="switch"
          // Its own colours are the page's, not those of a dark sheet over the game.
          className="switch border-current/35! not-checked:bg-current/20!"
          aria-describedby={hint ? id : undefined}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
      {hint && (
        <p id={id} className={`text-xs leading-relaxed ${SOFT}`}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function Slider({
  label,
  value,
  shown,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  shown: string;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex justify-between gap-3">
        {label}
        <bdi className={`tabular-nums ${SOFT}`}>{shown}</bdi>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={shown}
        onChange={(e) => onChange(Number(e.target.value))}
        className="block h-8 w-full accent-(--color-accent-solid)"
      />
    </label>
  );
}

export function Choice<T extends string>({ label, value, all, onChange }: { label: string; value: T; all: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <label className="flex min-h-10 items-center justify-between gap-3">
      <span className="min-w-0">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        // The list that opens is the system's own: it does not know what is behind this one.
        className="min-h-9 w-32 shrink-0 cursor-pointer rounded-lg border border-current/25 bg-transparent px-2 pointer-coarse:min-h-11 [&>option]:bg-white [&>option]:text-black"
      >
        {all.map(([v, name]) => (
          <option key={v} value={v}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One of three. */
export function Pick<T extends string>({ label, value, all, onChange }: { label: string; value: T; all: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <div role="group" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-2xl bg-current/10 p-1">
      {all.map(([v, name]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className="min-h-9 min-w-0 rounded-xl px-1.5 text-sm leading-tight font-medium break-words hover:bg-current/10 aria-pressed:bg-(--color-accent-solid) aria-pressed:text-white pointer-coarse:min-h-11"
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/** Calls `look` in every frame while it is on the page. */
export function useFrames(look: () => void) {
  const latest = useRef(look);
  useEffect(() => {
    latest.current = look;
  });
  useEffect(() => {
    let frame = 0;
    const next = () => {
      latest.current();
      frame = requestAnimationFrame(next);
    };
    next();
    return () => cancelAnimationFrame(frame);
  }, []);
}
