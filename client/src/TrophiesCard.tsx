import { Lock, Trophy as Cup } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Trophy, type TrophySet } from "./api";
import { t } from "./strings";
import { Button, Card } from "./ui";

const GRADES = ["platinum", "gold", "silver", "bronze"] as const;
const COLOR = { platinum: "#8fb8d8", gold: "#e0b13c", silver: "#a9b0b8", bronze: "#b9794a" } as const;
const FEW = 6;

/** A game's trophies: how many were earned, and which are missing. */
export function TrophiesCard({ console, title }: { console: string; title: string }) {
  const [sets, setSets] = useState<TrophySet[]>([]);
  const [user, setUser] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let on = true;
    setSets([]);
    void api.trophies(console, title).then(
      (found) => on && Array.isArray(found) && setSets(found),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [console, title]);
  const set = sets[user] ?? sets[0];
  if (!set?.trophies.length) return null;
  const earned = set.trophies.filter((x) => x.earned);
  // What was earned last comes first, then what is still to be had, in the game's order.
  const sorted = set.trophies.toSorted((a, b) => Number(b.earned) - Number(a.earned) || (b.at ?? 0) - (a.at ?? 0) || a.id - b.id);
  const percent = Math.floor((earned.length / set.trophies.length) * 100);
  return (
    <Card icon={Cup} title={t("trophies_title")}>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <p className="font-medium">{t("trophies_count", { done: earned.length, all: set.trophies.length, percent })}</p>
        <ul className="flex gap-3 text-sm text-(--muted) tabular-nums">
          {GRADES.map((g) => (
            <li key={g} className="flex items-center gap-1" title={t(`trophy_${g}`)}>
              <Cup size={14} aria-label={t(`trophy_${g}`)} style={{ color: COLOR[g] }} />
              {set.trophies.filter((x) => x.grade === g && x.earned).length}/{set.trophies.filter((x) => x.grade === g).length}
            </li>
          ))}
        </ul>
        {sets.length > 1 && (
          <select className="field ms-auto w-auto! py-1!" aria-label={t("saves_restore_user")} value={user} onChange={(e) => setUser(Number(e.target.value))}>
            {sets.map((s, n) => (
              <option key={s.user} value={n}>
                {t("saves_user", { user: s.user })}
              </option>
            ))}
          </select>
        )}
      </div>
      <progress className="mb-2 w-full" max={set.trophies.length} value={earned.length} aria-label={t("trophies_title")} />
      <ul className="divide-y divide-(--line)">
        {(all ? sorted : sorted.slice(0, FEW)).map((x) => (
          <Row key={x.id} console={console} trophy={x} />
        ))}
      </ul>
      {sorted.length > FEW && (
        <Button className="mt-3" onClick={() => setAll(!all)}>
          {all ? t("trophies_less") : t("trophies_all", { count: sorted.length })}
        </Button>
      )}
    </Card>
  );
}

function Row({ console, trophy: x }: { console: string; trophy: Trophy }) {
  const secret = x.hidden && !x.earned;
  const [picture, setPicture] = useState(true);
  return (
    <li className="flex items-center gap-3 py-2">
      <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-lg bg-(--color-surface-3)">
        {secret || !picture ? (
          <Lock size={17} aria-hidden className="text-(--muted)" />
        ) : (
          <img loading="lazy" alt="" src={api.picture(console, { path: x.picture, modified: "" })} onError={() => setPicture(false)} className={`size-full object-cover ${x.earned ? "" : "opacity-40 grayscale"}`} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block font-medium ${x.earned ? "" : "text-(--muted)"}`}>{secret ? t("trophy_secret") : x.name}</span>
        {!secret && <span className="block text-xs text-(--muted)">{x.detail}</span>}
      </span>
      {x.earned && x.at && <span className="shrink-0 text-xs text-(--muted)">{new Date(x.at).toLocaleDateString(document.documentElement.lang || undefined, { dateStyle: "medium" })}</span>}
      <Cup size={16} aria-label={t(`trophy_${x.grade}`)} style={{ color: COLOR[x.grade] }} className="shrink-0" />
    </li>
  );
}
