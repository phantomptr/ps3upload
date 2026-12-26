import {
  Copy,
  CopyPlus,
  Download,
  FolderOpen,
  FolderTree,
  Gamepad2,
  LayoutGrid,
  List,
  PackagePlus,
  RefreshCw,
  Search,
  SearchX,
  Trash2,
} from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { api, type Console, type Game } from "../api";
import { FolderDialog } from "../FolderDialog";
import { size, stamp } from "../format";
import { find, type GameGroup, groupOf, useGames, useSizes } from "../library";
import { asked, go } from "../nav";
import { notify } from "../notices";
import { PlaceDialog } from "../PlaceDialog";
import { t } from "../strings";
import { Button, Chip, Confirm, Empty, IconButton, Menu, Notice, Page, Skeletons, Spinner } from "../ui";

/** A picture out of the PS3, or an icon in its place. `cover`: it fills its frame. */
export function Picture({ src, cover = false }: { src: string; cover?: boolean }) {
  const [state, setState] = useState<"loading" | "there" | "gone">("loading");
  const image = state !== "gone" && (
    <img
      src={src}
      alt=""
      loading="lazy"
      className={`size-full object-cover transition-opacity duration-300 ${state === "there" ? "" : "opacity-0"}`}
      onLoad={() => setState("there")}
      onError={() => setState("gone")}
    />
  );
  const icon = state === "gone" && <Gamepad2 size={cover ? 40 : 22} strokeWidth={1.5} className="text-(--muted)" aria-hidden />;
  if (cover) return image || icon;
  return (
    <span className="grid h-12 w-21 shrink-0 place-items-center overflow-hidden rounded-lg bg-(--color-surface-3)">
      {image || icon}
    </span>
  );
}

const LOOK = "ps3upload.games.look";
const SORT = "ps3upload.games.sort";
const SORTS = ["name", "size", "date"] as const;
type Sort = (typeof SORTS)[number];
type Filter = "all" | GameGroup;
const FILTERS = [
  ["all", "games_all"],
  ["game", "nav_games"],
  ["app", "games_apps"],
  ["data", "games_extra"],
] as const satisfies [Filter, string][];

export function Games({
  console,
  onSent,
  openFolder,
}: {
  console: Console;
  onSent: () => void;
  openFolder: (path: string) => void;
}) {
  const { games, problem, reading, load } = useGames(console.id);
  const [search, setSearch] = useState(() => asked("q") ?? "");
  const [filter, setFilter] = useState<Filter>("all");
  const [grid, setGrid] = useState(() => localStorage.getItem(LOOK) !== "list");
  const [open, setOpen] = useState<{ what: "copy" | "place" | "delete"; game: Game } | null>(null);
  const sizeOf = useSizes(console.id, games);
  const [sort, setSort] = useState<Sort>(() => SORTS.find((s) => s === localStorage.getItem(SORT)) ?? "name");
  // Chosen in the search window while this screen is open.
  useEffect(() => {
    const changed = () => {
      const wanted = asked("q");
      if (wanted !== null) setSearch(wanted);
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  const found = find(games ?? [], useDeferredValue(search));
  const of = (f: Filter) => (f === "all" ? found : found.filter((g) => groupOf(g) === f));
  // By name is how they come.
  const shown =
    sort === "name"
      ? of(filter)
      : of(filter).toSorted((a, b) =>
          sort === "size" ? (sizeOf(b) ?? -1) - (sizeOf(a) ?? -1) : b.modified.localeCompare(a.modified),
        );
  const total = shown.reduce((sum, g) => sum + (sizeOf(g) ?? Number.NaN), 0);
  const look = (next: boolean) => {
    setGrid(next);
    localStorage.setItem(LOOK, next ? "grid" : "list");
  };

  const menu = (g: Game) => (
    <Menu
      label={t("more_for", { name: g.title })}
      items={[
        { label: t("copy_here"), icon: Download, onClick: () => setOpen({ what: "copy", game: g }) },
        { label: t("copy_to"), icon: CopyPlus, onClick: () => setOpen({ what: "place", game: g }) },
        { label: t("games_folder"), icon: FolderTree, onClick: () => openFolder(g.path) },
        {
          label: t("games_copy_id"),
          icon: Copy,
          onClick: () =>
            void navigator.clipboard?.writeText(g.id).then(
              () => notify({ tone: "info", title: t("copied", { text: g.id }) }),
              () => undefined,
            ),
        },
        { label: t("delete"), icon: Trash2, danger: true, onClick: () => setOpen({ what: "delete", game: g }) },
      ]}
    />
  );
  const facts = (g: Game) => {
    const bytes = sizeOf(g);
    return [g.id, g.version && `v${g.version}`, bytes !== undefined && size(bytes)].filter(Boolean).join(" · ");
  };

  return (
    <Page
      icon={Gamepad2}
      title={t("nav_games")}
      about={t("games_about")}
      actions={
        <Button look="primary" icon={<PackagePlus size={16} />} onClick={() => go("send", { open: "package" })}>
          {t("choose_package")}
        </Button>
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
            {FILTERS.map(([f, label]) => (
              <Chip key={f} on={filter === f} count={of(f).length} onClick={() => setFilter(f)}>
                {t(label)}
              </Chip>
            ))}
          </div>
          <div className="ms-auto flex items-center gap-1">
            {total > 0 && <span className="me-2 text-xs whitespace-nowrap text-(--muted) tabular-nums max-sm:hidden">{t("games_total", { size: size(total) })}</span>}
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
            <IconButton label={t("games_again")} disabled={reading} onClick={() => void load()}>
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
                  <Picture key={g.modified} cover src={api.picture(console.id, g)} />
                  {groupOf(g) !== "game" && (
                    <span className="cover-tag absolute start-2 top-2">
                      {t(groupOf(g) === "app" ? "games_app" : "games_data")}
                    </span>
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
                <Picture key={g.modified} src={api.picture(console.id, g)} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" title={g.title}>
                    {g.title}
                  </p>
                  <p className="truncate text-xs text-(--muted)">{facts(g)}</p>
                </div>
                <span className="hidden text-xs text-(--muted) tabular-nums lg:block">{stamp(g.modified)}</span>
                {menu(g)}
              </li>
            ))}
          </ul>
        )
      )}

      {open?.what === "copy" && (
        <FolderDialog
          onClose={() => setOpen(null)}
          onFolder={async (into) => {
            await api.fetch(console.id, open.game.path, into);
            onSent();
          }}
        />
      )}
      {open?.what === "place" && (
        <PlaceDialog
          console={console.id}
          paths={[open.game.path]}
          moves={false}
          onClose={() => setOpen(null)}
          onStarted={onSent}
          onMoved={() => setOpen(null)}
        />
      )}
      {open?.what === "delete" && (
        <Confirm
          title={t("games_remove_ask", { name: open.game.title })}
          body={t("games_remove_body")}
          yes={t("delete")}
          onYes={async () => {
            await api.remove(console.id, open.game.path);
            void load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </Page>
  );
}

const GRID = "grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]";
