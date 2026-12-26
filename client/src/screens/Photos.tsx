import { Clapperboard, Download, Images as Icon, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Console, errorText, type Media } from "../api";
import { FolderDialog } from "../FolderDialog";
import { size, stamp } from "../format";
import { t } from "../strings";
import { Button, Chip, Confirm, Dialog, Empty, Notice, Page, Skeletons } from "../ui";

type Filter = "all" | "photo" | "video";
/** So many at once: every picture comes over the network, one after the other. */
const STEP = 60;

/** The photos and videos on the PS3: look at them, copy them here, delete them. */
export function Photos({ console, onSent }: { console: Console; onSent: () => void }) {
  const [all, setAll] = useState<Media[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [most, setMost] = useState(STEP);
  const [open, setOpen] = useState<Media | null>(null);
  const [copying, setCopying] = useState<Media[] | null>(null);
  const [deleting, setDeleting] = useState<Media | null>(null);
  const load = useCallback(async () => {
    try {
      setAll(await api.media(console.id));
      setProblem(null);
    } catch (e) {
      setProblem(errorText(e));
    }
  }, [console.id]);
  useEffect(() => void load(), [load]);

  const of = (f: Filter) => (all ?? []).filter((m) => f === "all" || m.video === (f === "video"));
  const shown = of(filter);
  return (
    <Page
      icon={Icon}
      title={t("nav_photos")}
      about={t("photos_about")}
      actions={
        shown.length > 0 && (
          <Button look="primary" icon={<Download size={16} />} onClick={() => setCopying(shown)}>
            {t("photos_copy_all")}
          </Button>
        )
      }
    >
      {problem && (
        <div className="mb-4">
          <Notice action={<Button onClick={() => void load()}>{t("retry")}</Button>}>{problem}</Notice>
        </div>
      )}
      {!all && !problem && (
        <div className={GRID} role="status" aria-label={t("games_reading")}>
          <Skeletons count={8} className="aspect-video" />
        </div>
      )}
      {all?.length === 0 && <Empty icon={Icon} title={t("photos_none")} body={t("photos_none_body")} />}
      {!!all?.length && (
        <div className="mb-5 flex flex-wrap gap-2">
          {(["all", "photo", "video"] as const).map((f) => (
            <Chip key={f} on={filter === f} count={of(f).length} onClick={() => setFilter(f)}>
              {t(f === "all" ? "games_all" : f === "photo" ? "storage_photo" : "storage_video")}
            </Chip>
          ))}
        </div>
      )}
      <ul className={GRID}>
        {shown.slice(0, most).map((m) => (
          <li key={m.path} className="min-w-0">
            <button type="button" onClick={() => setOpen(m)} className="block w-full text-start">
              <span className="grid aspect-video place-items-center overflow-hidden rounded-2xl border border-(--glass-edge) bg-(--color-surface-3)">
                {m.video ? <Clapperboard size={30} aria-hidden className="text-(--muted)" /> : <Thumb console={console.id} item={m} />}
              </span>
              <span className="mt-1.5 block truncate px-1 text-sm font-medium" title={m.path}>
                {m.name}
              </span>
              <span className="block truncate px-1 text-xs text-(--muted)">{[stamp(m.modified), size(m.size)].join(" · ")}</span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length > most && (
        <div className="mt-6 text-center">
          <Button onClick={() => setMost((n) => n + STEP)}>{t("photos_more")}</Button>
        </div>
      )}
      {open && !copying && !deleting && (
        <Dialog
          wide
          title={open.name}
          onClose={() => setOpen(null)}
          footer={
            <>
              <Button look="danger" icon={<Trash2 size={16} />} onClick={() => setDeleting(open)}>
                {t("delete")}
              </Button>
              <Button icon={<Download size={16} />} onClick={() => setCopying([open])}>
                {t("copy_here")}
              </Button>
              <Button look="primary" autoFocus onClick={() => setOpen(null)}>
                {t("close")}
              </Button>
            </>
          }
        >
          {open.video ? (
            <p className="py-6 text-center text-(--muted)">{t("photos_video")}</p>
          ) : (
            <img src={api.picture(console.id, open)} alt={open.name} className="mx-auto max-h-[60dvh] rounded-xl object-contain" />
          )}
          <p className="mt-3 text-center text-xs text-(--muted)">{[stamp(open.modified), size(open.size)].join(" · ")}</p>
        </Dialog>
      )}
      {copying && (
        <FolderDialog
          onClose={() => setCopying(null)}
          onFolder={async (into) => {
            for (const m of copying) await api.fetch(console.id, m.path, into);
            onSent();
          }}
        />
      )}
      {deleting && (
        <Confirm
          title={t("delete_ask", { name: deleting.name })}
          body={t("delete_file_body")}
          yes={t("delete")}
          onYes={async () => {
            await api.remove(console.id, deleting.path);
            setOpen(null);
            void load();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </Page>
  );
}

function Thumb({ console, item }: { console: string; item: Media }) {
  const [gone, setGone] = useState(false);
  return gone ? (
    <Icon size={28} aria-hidden className="text-(--muted)" />
  ) : (
    <img src={api.picture(console, item)} alt="" loading="lazy" decoding="async" className="size-full object-cover" onError={() => setGone(true)} />
  );
}

const GRID = "grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]";
