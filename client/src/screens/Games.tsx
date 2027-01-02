import {
  CircleArrowUp,
  Copy,
  CopyPlus,
  Disc3,
  Download,
  FolderOpen,
  FolderTree,
  Gamepad2,
  LayoutGrid,
  List,
  PackagePlus,
  Play,
  RefreshCw,
  Search,
  SearchX,
  Trash2,
} from "lucide-react";
import { useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type Console, errorText } from "../api";
import { FolderDialog } from "../FolderDialog";
import { size, stamp } from "../format";
import { find, type Group, type Item, libraryBytes, libraryCards, runs, SYSTEMS, useItems, useSizes, withParts } from "../library";
import { asked, go } from "../nav";
import { lookForAll, useNewer } from "../newer";
import { notify } from "../notices";
import { PlaceDialog } from "../PlaceDialog";
import type { Starter } from "../starter";
import type { Live } from "../status";
import { t } from "../strings";
import { Button, Check, Chip, Confirm, Empty, IconButton, Menu, type MenuItem, Notice, Page, Skeletons, Spinner } from "../ui";
import { GamePage, inDrive } from "./GamePage";

/** A picture out of the PS3, or an icon in its place. `cover`: it fills its frame. */
export function Picture({ src, or, cover = false, disc = false }: { src: string; or?: string; cover?: boolean; disc?: boolean }) {
  const Icon = disc ? Disc3 : Gamepad2;
  const [state, setState] = useState<"loading" | "there" | "gone">("loading");
  const [other, setOther] = useState(false);
  const image = state !== "gone" && (
    <img
      src={other ? or : src}
      alt=""
      loading="lazy"
      className={`size-full object-cover transition-opacity duration-300 ${state === "there" ? "" : "opacity-0"}`}
      onLoad={() => setState("there")}
      onError={() => (or && !other ? setOther(true) : setState("gone"))}
    />
  );
  const icon = state === "gone" && <Icon size={cover ? 40 : 22} strokeWidth={1.5} className="text-(--muted)" aria-hidden />;
  if (cover) return image || icon;
  return (
    <span className="grid h-12 w-21 shrink-0 place-items-center overflow-hidden rounded-lg bg-(--color-surface-3)">
      {image || icon}
    </span>
  );
}

const scroller = () => document.querySelector("main");
const LOOK = "ps3upload.games.look";
const SORT = "ps3upload.games.sort";
const SORTS = ["name", "size", "date"] as const;
type Sort = (typeof SORTS)[number];
type Filter = "all" | Group;
const FILTERS = [
  ["all", "games_all"],
  ["game", "nav_games"],
  ["disc", "games_discs"],
  ["app", "games_apps"],
  ["data", "games_extra"],
] as const satisfies [Filter, string][];

export function Games({
  console,
  live,
  starter,
  onSent,
  openFolder,
}: {
  console: Console;
  live: Live;
  starter: Starter;
  onSent: () => void;
  openFolder: (path: string) => void;
}) {
  const { items: games, problem, reading, load, back } = useItems(console.id);
  /** Deleted by a try that did not get to its end. */
  const gone = useRef(new Set<string>());
  const [search, setSearch] = useState(() => asked("q") ?? "");
  const [filter, setFilter] = useState<Filter>("all");
  const [grid, setGrid] = useState(() => localStorage.getItem(LOOK) !== "list");
  const [open, setOpen] = useState<{ what: "copy" | "place" | "delete"; game: Item } | null>(null);
  /** Whether a game's updates and data are deleted with it. */
  const [partsToo, setPartsToo] = useState(false);
  useEffect(() => setPartsToo(false), [open]);
  const [page, setPage] = useState(() => asked("game"));
  /** How far down the list was when a game was opened. */
  const was = useRef(0);
  useLayoutEffect(() => {
    // In braces: a new browser answers a promise, which is no clean-up function.
    scroller()?.scrollTo(0, page ? 0 : was.current);
  }, [page]);
  const sizeOf = useSizes(console.id, games);
  const [sort, setSort] = useState<Sort>(() => SORTS.find((s) => s === localStorage.getItem(SORT)) ?? "name");
  // Chosen in the search window while this screen is open.
  useEffect(() => {
    const changed = () => {
      const wanted = asked("q");
      if (wanted !== null) setSearch(wanted);
      setPage(asked("game"));
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  const cards = libraryCards(games ?? []);
  const found = find(cards, useDeferredValue(search));
  const of = (f: Filter) => (f === "all" ? found : found.filter((g) => g.group === f));
  /** Of a card: with its updates and data. */
  const allOf = (g: Item) => withParts(g, sizeOf);
  // By name is how they come.
  const shown =
    sort === "name"
      ? of(filter)
      : of(filter).toSorted((a, b) =>
          sort === "size" ? (allOf(b) ?? -1) - (allOf(a) ?? -1) : b.modified.localeCompare(a.modified),
        );
  const total = libraryBytes(shown, sizeOf);
  const look = (next: boolean) => {
    setGrid(next);
    localStorage.setItem(LOOK, next ? "grid" : "list");
  };

  const { status, refresh } = live;
  const newer = useNewer(console.id);
  const openPage = (g: Item) => {
    if (!page) was.current = scroller()?.scrollTop ?? 0;
    go("games", { game: g.path });
  };
  const loadDisc = async (path: string | null) => {
    try {
      await api.loadDisc(console.id, path);
      const name = games?.find((g) => g.path === path)?.title;
      if (name) notify({ tone: "good", title: t("disc_loaded", { name }), body: t("disc_loaded_body") });
    } catch (e) {
      notify({ tone: "bad", title: errorText(e) });
    }
    await refresh();
  };
  const canStart = (g: Item) =>
    starter.can && g.group !== "data" && !g.encrypted && g.system !== "dvd" && g.system !== "bd";
  const discItems = (g: Item): MenuItem[] =>
    starter.can && g.group === "disc" && !g.encrypted
      ? [
          inDrive(g, status)
            ? { label: t("disc_out"), icon: Disc3, onClick: () => void loadDisc(null) }
            : { label: t("disc_load"), icon: Disc3, onClick: () => void loadDisc(g.path) },
        ]
      : [];
  const menu = (g: Item) => (
    <Menu
      label={t("more_for", { name: g.title })}
      items={[
        ...(canStart(g) && !runs(g, status) ? [{ label: t("start"), icon: Play, onClick: () => starter.choose(g) }] : []),
        ...discItems(g),
        { label: t("copy_here"), icon: Download, onClick: () => setOpen({ what: "copy", game: g }) },
        { label: t("copy_to"), icon: CopyPlus, onClick: () => setOpen({ what: "place", game: g }) },
        { label: t("games_folder"), icon: FolderTree, onClick: () => openFolder(g.group === "disc" ? g.path.slice(0, g.path.lastIndexOf("/")) : g.path) },
        ...(g.id
          ? [
              {
                label: t("games_copy_id"),
                icon: Copy,
                onClick: () =>
                  void navigator.clipboard?.writeText(g.id!).then(
                    () => notify({ tone: "info", title: t("copied", { text: g.id! }) }),
                    () => undefined,
                  ),
              },
            ]
          : []),
        { label: t("delete"), icon: Trash2, danger: true, onClick: () => setOpen({ what: "delete", game: g }) },
      ]}
    />
  );
  const facts = (g: Item) => {
    const bytes = allOf(g);
    return [g.id, g.version && `v${g.version}`, bytes !== undefined && size(bytes)].filter(Boolean).join(" · ");
  };

  const dialogs = (
    <>
      {open?.what === "copy" && (
        <FolderDialog
          onClose={() => setOpen(null)}
          onFolder={async (into) => {
            for (const file of open.game.files) await api.fetch(console.id, file, into);
            onSent();
          }}
        />
      )}
      {open?.what === "place" && (
        <PlaceDialog
          console={console.id}
          paths={open.game.files}
          moves={false}
          onClose={() => setOpen(null)}
          onStarted={onSent}
          onMoved={() => setOpen(null)}
        />
      )}
      {open?.what === "delete" && (
        <Confirm
          title={t("games_remove_ask", { name: open.game.title })}
          body={t(open.game.group === "disc" ? "disc_remove_body" : "games_remove_body")}
          yes={t("delete")}
          onYes={async () => {
            try {
              if (inDrive(open.game, status) && gone.current.size === 0) await api.loadDisc(console.id, null);
              for (const file of [...open.game.files, ...(partsToo ? (open.game.parts ?? []).flatMap((p) => p.files) : [])]) {
                // A second try, after one in the middle: the first ones are not there any more.
                if (gone.current.has(file)) continue;
                await api.remove(console.id, file);
                gone.current.add(file);
              }
            } finally {
              load();
            }
            if (page) go("games");
          }}
          onClose={() => (gone.current.clear(), setOpen(null))}
        >
          {!!open.game.parts?.length && (
            <div className="mt-3">
              <Check label={t("games_remove_parts")} checked={partsToo} onChange={setPartsToo} />
            </div>
          )}
        </Confirm>
      )}
    </>
  );

  const shownPage = page && (cards.find((g) => g.path === page) ?? games?.find((g) => g.path === page));
  if (shownPage) {
    return (
      <>
        <GamePage
          console={console}
          status={status}
          item={shownPage}
          // A disc or game as its card: the version it came with is of no use to anybody.
          others={[...cards.filter((g) => g.group !== "data"), ...(games ?? []).filter((g) => g.group === "data")]}
          bytes={allOf(shownPage)}
          sizeOf={sizeOf}
          starter={starter}
          onBack={() => go("games")}
          onOpen={openPage}
          onCopyHere={() => setOpen({ what: "copy", game: shownPage })}
          onCopyThere={() => setOpen({ what: "place", game: shownPage })}
          onDelete={() => setOpen({ what: "delete", game: shownPage })}
          onDisc={loadDisc}
          openFolder={openFolder}
          onSent={onSent}
        />
        {dialogs}
      </>
    );
  }

  return (
    <Page
      icon={Gamepad2}
      title={t("nav_games")}
      about={t("games_about")}
      actions={
        <>
          {!!games?.length && (
            <Button
              icon={<CircleArrowUp size={16} />}
              busy={!!newer.looking}
              onClick={() =>
                void lookForAll(console.id, cards).then(({ newer, failed }) =>
                  notify({ tone: failed ? "info" : "good", title: newer ? t("newer_found", { count: newer }) : t("newer_none"), body: failed ? t("newer_failed", { count: failed }) : undefined }),
                )
              }
            >
              {newer.looking ? t("newer_looking", { left: newer.looking.left }) : t("updates_look")}
            </Button>
          )}
          <Button look="primary" icon={<PackagePlus size={16} />} onClick={() => go("send", { open: "package" })}>
            {t("choose_package")}
          </Button>
        </>
      }
    >
      {problem && (
        <div className="mb-4">
          <Notice action={<Button onClick={load}>{t("retry")}</Button>}>{problem}</Notice>
        </div>
      )}

      {!!games?.length && (
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <label className="relative min-w-44 flex-1 sm:max-w-72">
            <Search size={16} aria-hidden className="absolute start-3.5 top-1/2 -translate-y-1/2 text-(--muted)" />
            <input
              type="search"
              className="field rounded-full! ps-10!"
              aria-label={t("games_search")}
              placeholder={t("games_search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="flex max-w-full gap-2 overflow-x-auto p-0.5">
            {FILTERS.filter(([f]) => f === "all" || filter === f || cards.some((g) => g.group === f)).map(([f, label]) => (
              <Chip key={f} on={filter === f} count={of(f).length} onClick={() => setFilter(f)}>
                {t(label)}
              </Chip>
            ))}
          </div>
          <div className="ms-auto flex items-center gap-1">
            {total !== undefined && total > 0 && <span className="me-2 text-xs whitespace-nowrap text-(--muted) tabular-nums max-sm:hidden">{t("games_total", { size: size(total) })}</span>}
            <select
              className="field me-1 w-auto! rounded-full! py-1!"
              aria-label={t("games_sort")}
              value={sort}
              onChange={(e) => {
                const next = e.target.value as Sort;
                setSort(next);
                localStorage.setItem(SORT, next);
              }}
            >
              {SORTS.map((s) => (
                <option key={s} value={s}>
                  {t(`games_by_${s}`)}
                </option>
              ))}
            </select>
            <IconButton label={t("games_again")} disabled={reading} onClick={load}>
              {reading ? <Spinner /> : <RefreshCw size={17} />}
            </IconButton>
            <IconButton label={t("look_grid")} aria-pressed={grid} onClick={() => look(true)}>
              <LayoutGrid size={17} />
            </IconButton>
            <IconButton label={t("look_list")} aria-pressed={!grid} onClick={() => look(false)}>
              <List size={17} />
            </IconButton>
          </div>
        </div>
      )}

      {!games && !problem && (
        <>
          <p className="sr-only" role="status">
            {t("games_reading")}
          </p>
          <div className={GRID}>
            <Skeletons count={6} className="aspect-[320/200]" />
          </div>
        </>
      )}
      {games?.length === 0 && (
        <Empty icon={Gamepad2} title={t("games_none")} body={t("games_none_body")}>
          <Button look="primary" icon={<PackagePlus size={16} />} onClick={() => go("send", { open: "package" })}>
            {t("choose_package")}
          </Button>
          <Button icon={<FolderOpen size={16} />} onClick={() => go("send", { open: "game" })}>
            {t("game_folder_open")}
          </Button>
        </Empty>
      )}
      {!!games?.length && shown.length === 0 && (
        <Empty icon={SearchX} title={t("games_not_found")}>
          <Button
            onClick={() => {
              setSearch("");
              setFilter("all");
            }}
          >
            {t("games_show_all")}
          </Button>
        </Empty>
      )}
      {filter === "data" && shown.length > 0 && <p className="mb-4 text-(--muted)">{t("games_extra_body")}</p>}

      {grid ? (
        <ul className={GRID}>
          {shown.map((g) => (
            <li key={g.path} className="group min-w-0">
              <div className="cover">
                <div>
                  <button type="button" onClick={() => openPage(g)} aria-label={g.title} className="absolute inset-0 grid place-items-center">
                    <Picture key={`${back} ${g.picture}`} cover src={g.picture} or={g.orPicture} disc={g.group === "disc"} />
                  </button>
                  {tagOf(g) && <span className="cover-tag pointer-events-none absolute start-2 top-2">{tagOf(g)}</span>}
                  {newer.has(g.id) && !runs(g, status) && (
                    <span className="cover-tag pointer-events-none absolute end-2 top-2 flex items-center gap-1 text-(--accent)">
                      <CircleArrowUp size={13} aria-hidden />
                      {t("newer_tag")}
                    </span>
                  )}
                  {g.group !== "data" && runs(g, status) && (
                    <span className="cover-tag pointer-events-none absolute end-2 top-2 flex items-center gap-1.5 text-(--good)">
                      <span aria-hidden className="size-1.5 rounded-full bg-current" />
                      {t("game_runs")}
                    </span>
                  )}
                  {canStart(g) && !runs(g, status) && (
                    <button
                      type="button"
                      aria-label={`${t("start")}: ${g.title}`}
                      title={t("start")}
                      disabled={!!starter.starting}
                      onClick={() => starter.choose(g)}
                      className="cover-start"
                    >
                      {starter.starting === g.path ? <Spinner /> : <Play size={17} fill="currentColor" aria-hidden />}
                    </button>
                  )}
                </div>
              </div>
              <div className="flex items-start gap-1 px-1 pt-2.5">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 font-medium break-words" title={g.title}>
                    {g.title}
                  </p>
                  <p className="mt-0.5 text-xs text-(--muted)">{facts(g)}</p>
                </div>
                {menu(g)}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        shown.length > 0 && (
          <ul className="card divide-y divide-(--line)">
            {shown.map((g) => (
              <li key={g.path} className="flex items-center gap-3 px-3 py-2 hover:bg-(--hover)">
                <button type="button" onClick={() => openPage(g)} className="flex min-w-0 flex-1 items-center gap-3 text-start">
                  <Picture key={`${back} ${g.picture}`} src={g.picture} or={g.orPicture} disc={g.group === "disc"} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={g.title}>
                      {g.title}
                    </span>
                    <span className="block truncate text-xs text-(--muted)">{[tagOf(g), facts(g)].filter(Boolean).join(" · ")}</span>
                  </span>
                </button>
                <span className="hidden text-xs text-(--muted) tabular-nums lg:block">{stamp(g.modified)}</span>
                {menu(g)}
              </li>
            ))}
          </ul>
        )
      )}

      {dialogs}
    </Page>
  );
}

/** What it is, when it is not simply a game. */
const tagOf = (g: Item) =>
  g.system ? SYSTEMS[g.system] : g.group === "app" ? t("games_app") : g.group === "data" ? t("games_data") : null;

const GRID = "grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]";
