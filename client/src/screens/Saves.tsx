import { ArchiveRestore, Download, Save as Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Console, errorText, type Save } from "../api";
import { FolderDialog } from "../FolderDialog";
import { stamp } from "../format";
import { t } from "../strings";
import { Button, IconButton, Notice, Page, Spinner } from "../ui";
import { Picture } from "./Games";

export function Saves({ console, onSent }: { console: Console; onSent: () => void }) {
  const [found, setFound] = useState<{ users: string[]; saves: Save[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** What to back up, or "restore". */
  const [open, setOpen] = useState<Save[] | "restore" | null>(null);
  const [user, setUser] = useState("");
  const [kept, setKept] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api.saves(console.id);
      setFound(next);
      setUser((before) => before || (next.users[0] ?? ""));
      setProblem(null);
    } catch (e) {
      setProblem(errorText(e));
    }
  }, [console.id]);
  useEffect(() => void load(), [load]);

  return (
    <Page
      icon={Icon}
      title={t("nav_saves")}
      about={t("saves_about")}
      actions={
        found && (
          <>
            {found.users.length > 0 && (
              <Button icon={<ArchiveRestore size={16} />} onClick={() => setOpen("restore")}>
                {t("saves_restore")}
              </Button>
            )}
            {found.saves.length > 0 && (
              <Button
                look="primary"
                icon={<Download size={16} />}
                onClick={() => setOpen(found.saves)}
              >
                {t("saves_back_up_all")}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="mb-4 flex flex-col gap-3">
        {problem && <Notice>{problem}</Notice>}
        {kept && <Notice>{t("saves_kept", { path: kept })}</Notice>}
        <p className="text-xs text-(--muted)">{t("saves_untested")}</p>
      </div>
      {!found && !problem && (
        <div className="flex items-center gap-3 text-(--muted)" role="status">
          <Spinner /> {t("games_reading")}
        </div>
      )}
      {found?.saves.length === 0 && (
        <div className="card p-10 text-center">
          <p className="font-medium">{t("saves_none")}</p>
          <p className="mt-1 text-(--muted)">{t("saves_none_body")}</p>
        </div>
      )}
      <ul className="grid gap-3 md:grid-cols-2">
        {found?.saves.map((s) => (
          <li key={s.path} className="card flex items-center gap-3 p-3">
            <Picture src={api.picture(console.id, s)} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium" title={s.title}>
                {s.title}
              </p>
              <p className="truncate text-xs text-(--muted)" title={s.detail ?? undefined}>
                {s.detail ?? s.name}
              </p>
              <p className="truncate text-xs text-(--muted)">
                {[stamp(s.modified), found.users.length > 1 && t("saves_user", { user: s.user })]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <IconButton label={t("saves_back_up", { name: s.title })} onClick={() => setOpen([s])}>
              <Download size={18} />
            </IconButton>
          </li>
        ))}
      </ul>
      {Array.isArray(open) && (
        <FolderDialog
          title={t("saves_pick")}
          onClose={() => setOpen(null)}
          onFolder={async (into) => {
            for (const save of open) await api.fetch(console.id, save.path, into);
            onSent();
          }}
        />
      )}
      {open === "restore" && (
        <FolderDialog
          title={t("saves_restore_pick")}
          yes={t("saves_restore_yes")}
          onClose={() => setOpen(null)}
          onFolder={async (folder) => {
            const done = await api.restore(console.id, folder, user);
            setOpen(null);
            if (done.kept) setKept(done.kept);
            else onSent();
          }}
        >
          <p className="mb-2 text-(--muted)">{t("saves_restore_body")}</p>
          <p className="mb-3 font-medium">{t("saves_restore_close")}</p>
          {found && found.users.length > 1 && (
            <label className="mb-3 block">
              <span className="mb-1 block text-sm font-medium">{t("saves_restore_user")}</span>
              <select className="field" value={user} onChange={(e) => setUser(e.target.value)}>
                {found.users.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </label>
          )}
        </FolderDialog>
      )}
    </Page>
  );
}
