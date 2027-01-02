import { ArrowLeft, CircleArrowUp, CopyPlus, Disc3, Download, FolderTree, LockKeyhole, MonitorPlay, Play, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Console, errorText, type Fetching, type GameDetails, type GameUpdate, type Played, type Save, type Status } from "../api";
import { DoctorCard } from "../DoctorCard";
import { FolderDialog } from "../FolderDialog";
import { duration, size, stamp } from "../format";
import { type Item, runs, sameGame, SYSTEMS } from "../library";
import { forgetNewer, remember } from "../newer";
import type { Starter } from "../starter";
import { t } from "../strings";
import { TrophiesCard } from "../TrophiesCard";
import { ActionError, Button, Card, IconButton, Metric, Notice, useAction } from "../ui";
import { Picture } from "./Games";

export const inDrive = (item: Item, status: Status | null) => item.group === "disc" && status?.disc?.path === item.path;

/** One game: its pictures, what can be done with it, and what belongs to it. */
export function GamePage({
  console,
  status,
  item,
  others,
  bytes,
  sizeOf,
  starter,
  onBack,
  onOpen,
  onCopyHere,
  onCopyThere,
  onDelete,
  onDisc,
  openFolder,
  onSent,
}: {
  console: Console;
  status: Status | null;
  item: Item;
  others: Item[];
  bytes: number | undefined;
  sizeOf: (item: Item) => number | undefined;
  starter: Starter;
  onBack: () => void;
  onOpen: (item: Item) => void;
  onCopyHere: () => void;
  onCopyThere: () => void;
  onDelete: () => void;
  onDisc: (path: string | null) => Promise<void>;
  openFolder: (path: string) => void;
  onSent: () => void;
}) {
  const [details, setDetails] = useState<GameDetails | null>(null);
  const [saves, setSaves] = useState<Save[] | null>(null);
  /** Why the saves could not be read. */
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [backUp, setBackUp] = useState<Save | null>(null);
  const [moving, setMoving] = useState(false);
  const [played, setPlayed] = useState<Played[]>([]);
  useEffect(() => void api.played(console.id).then((all) => Array.isArray(all) && setPlayed(all), () => undefined), [console.id]);
  const time = played.find((p) => sameGame(p.id, item.id) && p.seconds >= 60);
  const [noBackground, setNoBackground] = useState(false);
  const disc = item.group === "disc";
  useEffect(() => {
    let on = true;
    setDetails(null);
    setSaves(null);
    setProblem(null);
    setNoBackground(false);
    void (async () => {
      if (!disc) {
        const next = await api.game(console.id, item.path).catch(() => null);
        if (on) setDetails(next);
      }
      try {
        const all = await api.saves(console.id);
        if (on) setSaves(all.saves);
      } catch (e) {
        if (on) setProblem(errorText(e));
      }
    })();
    return () => {
      on = false;
    };
  }, [console.id, item.path, disc, round]);

  const mine = saves?.filter((s) => sameGame(item.id, s.name));
  const family = others.filter((o) => o.path !== item.path && sameGame(item.id, o.id));
  const { version } = item;
  const running = runs(item, status);
  const lies = inDrive(item, status);
  const film = item.system === "dvd" || item.system === "bd";
  const startable = !item.encrypted && !film && (disc || (details ? details.starts : item.group !== "data"));
  /** What starts from here: an update cannot, but the disc it belongs to can. */
  const player = startable ? item : details && !details.starts ? family.find((o) => o.group === "disc" && o.system === "ps3" && !o.encrypted) : undefined;
  const change = async (path: string | null) => {
    setMoving(true);
    await onDisc(path).finally(() => setMoving(false));
  };

  return (
    <div className="app-page">
      <Button look="quiet" className="mb-3 -ms-3" icon={<ArrowLeft size={16} className="rtl:rotate-180" />} onClick={onBack}>
        {t("nav_games")}
      </Button>
      <section className="card waves relative mb-6 overflow-hidden text-white">
        {details?.background && !noBackground && (
          <img
            src={api.background(console.id, item.path)}
            alt=""
            className="anim-toast absolute inset-0 size-full object-cover opacity-60"
            onError={() => setNoBackground(true)}
          />
        )}
        <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-black/10" />
        <div className="relative z-10 flex flex-col gap-5 p-5 pt-16 sm:flex-row sm:items-end sm:p-7 sm:pt-28">
          <div className="grid aspect-[320/176] w-44 shrink-0 place-items-center overflow-hidden rounded-2xl bg-white/10 shadow-2xl ring-1 ring-white/20 sm:w-60">
            <Picture key={item.picture} cover src={item.picture} or={item.orPicture} disc={disc} />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl leading-tight font-bold tracking-[-0.02em] [overflow-wrap:anywhere] sm:text-3xl">{item.title}</h1>
            <p className="mt-1 text-sm text-white/80">
              {[item.system && SYSTEMS[item.system], item.id, version && t("about_version", { version })].filter(Boolean).join(" · ")}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {starter.can && running && (
                <button type="button" className={BIG} disabled={starter.closing} onClick={starter.close}>
                  <Square size={15} fill="currentColor" aria-hidden />
                  {t("game_close")}
                </button>
              )}
              {starter.can && !running && player && (
                <button type="button" className={BIG} disabled={!!starter.starting} onClick={() => starter.start(player)}>
                  <Play size={16} fill="currentColor" aria-hidden />
                  {t(starter.starting === player.path ? "start_busy" : "start")}
                </button>
              )}
              {starter.can && !running && player && (
                <button type="button" className={GLASS} disabled={!!starter.starting} onClick={() => starter.startHere(player)}>
                  <MonitorPlay size={16} aria-hidden />
                  {t("start_here")}
                </button>
              )}
              {starter.can && disc && !item.encrypted && !running && (
                <button type="button" className={GLASS} disabled={moving || !!starter.starting} onClick={() => void change(lies ? null : item.path)}>
                  <Disc3 size={16} aria-hidden className={moving ? "animate-spin" : ""} />
                  {t(lies ? "disc_out" : "disc_load")}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="mb-4 flex flex-col gap-3 empty:hidden">
        {item.encrypted && (
          <Notice>
            <LockKeyhole size={15} aria-hidden className="me-1.5 inline" />
            {t("disc_encrypted")}
          </Notice>
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="grid min-w-0 gap-4">
          <Card title={t("game_saves")}>
            {mine?.length ? (
              <ul className="divide-y divide-(--line)">
                {mine.map((s) => (
                  <li key={s.path} className="flex items-center gap-3 py-2">
                    <Picture src={api.picture(console.id, s)} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{s.detail ?? s.title}</p>
                      <p className="truncate text-xs text-(--muted)">{stamp(s.modified)}</p>
                    </div>
                    <IconButton label={t("saves_back_up", { name: s.title })} onClick={() => setBackUp(s)}>
                      <Download size={18} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            ) : problem ? (
              <Notice action={<Button onClick={() => setRound(round + 1)}>{t("retry")}</Button>}>{problem}</Notice>
            ) : (
              <p className="text-(--muted)">{t(saves ? "game_saves_none" : "games_reading")}</p>
            )}
          </Card>
          {/^[A-Z]{4}\d{5}$/.test(item.id ?? "") && !film && <Updates key={item.id} console={console.id} id={item.id!} name={item.title} />}
          {!film && <TrophiesCard key={`trophies ${item.path}`} console={console.id} title={item.title} />}
          {!film && <DoctorCard key={`check ${item.path}`} console={console.id} path={item.path} />}
          {family.length > 0 && (
            <Card title={t("game_family")}>
              <ul className="divide-y divide-(--line)">
                {family.map((o) => (
                  <li key={o.path}>
                    <button type="button" onClick={() => onOpen(o)} className="flex w-full items-center gap-3 py-2 text-start hover:underline">
                      <Picture src={o.picture} disc={o.group === "disc"} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{o.title}</span>
                        <span className="block truncate text-xs text-(--muted)">
                          {[o.system ? SYSTEMS[o.system] : t("games_data"), o.version && t("about_version", { version: o.version }), sizeOf(o) !== undefined && size(sizeOf(o)!)].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
        <Card title={t("game_about")}>
          <Metric label={t("game_id")} value={item.id} />
          <Metric label={t("game_version")} value={version} />
          <Metric label={t("game_needs")} value={details?.needs} />
          <Metric label={t("game_size")} value={bytes === undefined ? null : size(bytes)} />
          <Metric label={t("game_added")} value={stamp(item.modified)} />
          {time && <Metric label={t("played_time")} value={duration(time.seconds)} />}
          {time && <Metric label={t("played_last")} value={new Date(time.last).toLocaleDateString(document.documentElement.lang || undefined, { dateStyle: "medium" })} />}
          <div className="mt-4 grid gap-1">
            <Row icon={Download} label={t("copy_here")} onClick={onCopyHere} />
            <Row icon={CopyPlus} label={t("copy_to")} onClick={onCopyThere} />
            <Row icon={FolderTree} label={t("games_folder")} onClick={() => openFolder(disc ? item.path.slice(0, item.path.lastIndexOf("/")) : item.path)} />
            <Row icon={Trash2} label={t("delete")} danger onClick={onDelete} />
          </div>
        </Card>
      </div>
      {backUp && (
        <FolderDialog
          title={t("saves_pick")}
          onClose={() => setBackUp(null)}
          onFolder={async (into) => {
            await api.fetch(console.id, backUp.path, into);
            onSent();
          }}
        />
      )}
    </div>
  );
}

const BIG =
  "inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-6 text-sm font-semibold text-[#0d2f66] hover:bg-white/90 disabled:opacity-60";
const GLASS =
  "inline-flex min-h-11 items-center gap-2 rounded-full bg-white/15 px-5 text-sm font-medium text-white ring-1 ring-white/25 backdrop-blur hover:bg-white/25 disabled:opacity-60";

function Row({ icon: Icon, label, danger, onClick }: { icon: typeof Play; label: string; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`-mx-2 flex min-h-10 items-center gap-3 rounded-(--radius-field) px-2 text-start hover:bg-(--hover) ${danger ? "text-(--bad)" : ""}`}
    >
      <Icon size={16} aria-hidden className={danger ? "" : "text-(--muted)"} />
      {label}
    </button>
  );
}

/** Looks for updates when asked to, and gets them: from Sony's server into Downloads, then onto the PS3. */
function Updates({ console, id, name }: { console: string; id: string; name: string }) {
  const [found, setFound] = useState<{ has: string | null; updates: GameUpdate[] } | null>(null);
  const [fetching, setFetching] = useState<Fetching | null>(null);
  const { busy, error, run } = useAction();
  const mine = fetching?.id === id && fetching.console === console ? fetching : null;
  const running = mine?.state === "running";
  useEffect(() => void api.fetching().then(setFetching, () => undefined), []);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void api.fetching().then(setFetching, () => undefined), 1000);
    return () => clearInterval(timer);
  }, [running]);
  // Said once: the next time this page opens it offers to look again.
  const done = mine?.state === "done";
  useEffect(() => {
    if (!done) return;
    forgetNewer(console, id);
    void api.endFetching().catch(() => undefined);
  }, [done]);
  const total = found?.updates.reduce((sum, u) => sum + u.size, 0) ?? 0;
  return (
    <Card title={t("updates_title")} icon={CircleArrowUp}>
      {running ? (
        <>
          <p>{t("updates_running", { done: size(mine.bytes_done), total: size(mine.bytes_total) })}</p>
          <progress className="mt-2 w-full accent-(--color-accent)" value={mine.bytes_done} max={mine.bytes_total} />
          <Button className="mt-3" onClick={() => void api.endFetching()}>
            {t("cancel")}
          </Button>
        </>
      ) : done ? (
        <p className="text-(--good)">{t("updates_done")}</p>
      ) : found ? (
        found.updates.length === 0 ? (
          <p className="text-(--muted)">{t("updates_none")}</p>
        ) : (
          <>
            <ul className="mb-3 divide-y divide-(--line)">
              {found.updates.map((u) => (
                <li key={u.version} className="flex min-h-9 items-center gap-3">
                  <span className="flex-1 font-medium">{t("about_version", { version: u.version })}</span>
                  <bdi className="text-(--muted) tabular-nums">{size(u.size)}</bdi>
                </li>
              ))}
            </ul>
            <Button look="primary" busy={busy} onClick={() => run(async () => setFetching(await api.getUpdates(console, id, name)))}>
              {t("updates_get", { size: size(total) })}
            </Button>
          </>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-48 flex-1 text-(--muted)">{t("updates_body")}</p>
          <Button busy={busy} onClick={() => run(async () => setFound(remember(console, id, await api.gameUpdates(console, id))))}>
            {t("updates_look")}
          </Button>
        </div>
      )}
      <ActionError text={mine?.state === "failed" ? mine.error : error} />
    </Card>
  );
}
