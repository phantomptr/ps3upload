import { Download, Gamepad2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Console, errorText, type Game } from "../api";
import { FolderDialog } from "../FolderDialog";
import { t } from "../strings";
import { Confirm, IconButton, Notice, Page, Spinner } from "../ui";

export function Picture({ src }: { src: string }) {
  const [gone, setGone] = useState(false);
  return (
    <span className="grid h-12 w-21 shrink-0 place-items-center overflow-hidden rounded-lg bg-(--hover)">
      {gone ? (
        <Gamepad2 size={22} className="text-(--muted)" aria-hidden />
      ) : (
        <img
          src={src}
          alt=""
          loading="lazy"
          className="size-full object-cover"
          onError={() => setGone(true)}
        />
      )}
    </span>
  );
}

export function Games({ console, onSent }: { console: Console; onSent: () => void }) {
  const [games, setGames] = useState<Game[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<{ what: "copy" | "delete"; game: Game } | null>(null);

  const load = useCallback(async () => {
    try {
      setGames(await api.games(console.id));
      setProblem(null);
    } catch (e) {
      setProblem(errorText(e));
    }
  }, [console.id]);
  useEffect(() => void load(), [load]);

  const words = search.trim().toLowerCase();
  const found = games?.filter((g) => `${g.title} ${g.id}`.toLowerCase().includes(words)) ?? [];
  const main = found.filter((g) => g.kind === "game" || g.kind === "app");
  const extra = found.filter((g) => g.kind === "data" || g.kind === "other");

  const list = (shown: Game[]) => (
    <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
      {shown.map((g) => (
        <li key={g.path} className="card flex items-center gap-3 p-3">
          <Picture src={api.picture(console.id, g)} />
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 font-medium break-words" title={g.title}>
              {g.title}
            </p>
            <p className="text-xs text-(--muted)">
              {[g.id, g.version && t("games_version", { version: g.version })]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <IconButton
            label={t("games_back_up", { name: g.title })}
            onClick={() => setOpen({ what: "copy", game: g })}
          >
            <Download size={18} />
          </IconButton>
          <IconButton
            label={t("games_remove", { name: g.title })}
            onClick={() => setOpen({ what: "delete", game: g })}
          >
            <Trash2 size={18} />
          </IconButton>
        </li>
      ))}
    </ul>
  );

  return (
    <Page
      icon={Gamepad2}
      title={t("nav_games")}
      about={t("games_about")}
      actions={
        !!games?.length && (
          <input
            type="search"
            className="field w-56"
            aria-label={t("games_search")}
            placeholder={t("games_search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )
      }
    >
      {problem && (
        <div className="mb-4">
          <Notice>{problem}</Notice>
        </div>
      )}
      {!games && !problem && (
        <div className="flex items-center gap-3 text-(--muted)" role="status">
          <Spinner /> {t("games_reading")}
        </div>
      )}
      {games && main.length === 0 && !words && (
        <div className="card p-10 text-center">
          <p className="font-medium">{t("games_none")}</p>
          <p className="mt-1 text-(--muted)">{t("games_none_body")}</p>
        </div>
      )}
      {list(main)}
      {extra.length > 0 && (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">{t("games_extra")}</h2>
          <p className="mb-3 text-(--muted)">{t("games_extra_body")}</p>
          {list(extra)}
        </section>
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
