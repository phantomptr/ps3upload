import { ArchiveRestore, Download, FolderSync, Save as Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type AutoSave, type Console, errorText, type Save } from "../api";
import { FolderDialog } from "../FolderDialog";
import { place, stamp } from "../format";
import { t } from "../strings";
import { ActionError, Button, Empty, IconButton, Notice, Page, Skeletons, useAction } from "../ui";
import { Picture } from "./Games";

export function Saves({ console, onSent }: { console: Console; onSent: () => void }) {
  const [found, setFound] = useState<{ users: string[]; saves: Save[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** What to back up, or "restore". */
  const [open, setOpen] = useState<Save[] | "restore" | null>(null);
  const [user, setUser] = useState("");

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
        <p className="text-xs text-(--muted)">{t("saves_untested")}</p>
      </div>
      <Auto console={console.id} />
      {!found && !problem && (
        <div className="grid gap-3 md:grid-cols-2" role="status" aria-label={t("games_reading")}>
          <Skeletons count={6} className="h-19" />
        </div>
      )}
      {found?.saves.length === 0 && (
        <Empty icon={Icon} title={t("saves_none")} body={t("saves_none_body")} />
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
            await api.restore(console.id, folder, user);
            setOpen(null);
            onSent();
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

/** Backs saves up by itself, into one folder. */
function Auto({ console }: { console: string }) {
  const [plan, setPlan] = useState<AutoSave | null | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => void api.autoSave(console).then(setPlan, () => undefined), [console]);
  if (plan === undefined) return null;
  const set = async (folder: string | null) => {
    setPlan((await api.setAutoSave(console, folder)).plan);
    setChoosing(false);
  };
  return (
    <section className="card mb-4 flex flex-wrap items-center gap-4 p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-(--color-accent-soft) text-(--accent)">
        <FolderSync size={18} aria-hidden />
      </span>
      <div className="min-w-48 flex-1">
        <h2 className="font-semibold">{t("auto_title")}</h2>
        <p className="mt-0.5 text-(--muted) [overflow-wrap:anywhere]">
          {plan ? t("auto_on", { path: place(plan.folder) }) : t("auto_off")}
        </p>
        {plan?.looked && (
          <p className="mt-0.5 text-xs text-(--muted)">
            {t("auto_looked", { when: new Date(plan.looked).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        )}
        {plan?.problem && <p className="mt-0.5 text-xs text-(--warn)">{plan.problem}</p>}
        <ActionError text={error} />
      </div>
      <div className="flex flex-wrap gap-2">
        {plan && (
          <Button look="quiet" busy={busy} onClick={() => run(() => set(null))}>
            {t("auto_stop")}
          </Button>
        )}
        <Button look={plan ? "plain" : "primary"} disabled={busy} onClick={() => setChoosing(true)}>
          {t(plan ? "auto_folder" : "auto_start")}
        </Button>
      </div>
      {choosing && (
        <FolderDialog title={t("auto_pick")} yes={t("auto_yes")} onClose={() => setChoosing(false)} onFolder={set}>
          <p className="mb-3 text-(--muted)">{t("auto_pick_body")}</p>
        </FolderDialog>
      )}
    </section>
  );
}
