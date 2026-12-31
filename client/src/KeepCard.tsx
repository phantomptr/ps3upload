import { ArchiveRestore } from "lucide-react";
import { useState } from "react";
import { api, type Console, orMissing } from "./api";
import { FolderDialog } from "./FolderDialog";
import { t } from "./strings";
import { Button, Card, Check } from "./ui";

const KINDS = [
  ["saves", "nav_saves"],
  ["photo", "storage_photo"],
  ["video", "storage_video"],
  ["music", "storage_music"],
] as const;
type Kind = (typeof KINDS)[number][0];

/** Everything that is somebody's own, into one folder: before a new drive, or before the PS3 is set up anew. */
export function KeepCard({ console, onSent }: { console: Console; onSent: () => void }) {
  const [wanted, setWanted] = useState<ReadonlySet<Kind>>(new Set(KINDS.map(([k]) => k)));
  const [choosing, setChoosing] = useState(false);
  const begin = async (into: string) => {
    const day = new Date().toLocaleDateString("sv");
    const folder = (await api.localMkdir(into, `${console.name.replace(/[<>:"/\\|?*]/g, "_").trim() || "PS3"} ${day}`)).path;
    let count = 0;
    if (wanted.has("saves")) {
      // Each user has saves of their own, which would all be called the same.
      for (const user of (await api.saves(console.id)).users) {
        const { entries } = await api.files(console.id, `/dev_hdd0/home/${user}/savedata`).catch(orMissing({ entries: [] }));
        if (!entries.length) continue;
        const mine = (await api.localMkdir(folder, user)).path;
        await api.fetch(console.id, `/dev_hdd0/home/${user}/savedata`, mine);
        count += 1;
      }
    }
    for (const kind of ["photo", "video", "music"] as const) {
      if (!wanted.has(kind)) continue;
      const { entries } = await api.files(console.id, `/dev_hdd0/${kind}`).catch(orMissing({ entries: [] }));
      if (!entries.length) continue;
      await api.fetch(console.id, `/dev_hdd0/${kind}`, folder);
      count += 1;
    }
    if (!count) throw new Error(t("keep_nothing"));
    onSent();
  };
  return (
    <Card icon={ArchiveRestore} title={t("keep_title")}>
      <p className="mb-2 max-w-3xl text-(--muted)">{t("keep_about")}</p>
      <div className="mb-3 flex flex-wrap gap-x-8">
        {KINDS.map(([kind, label]) => (
          <Check
            key={kind}
            label={t(label)}
            checked={wanted.has(kind)}
            onChange={(on) => {
              const next = new Set(wanted);
              if (on) next.add(kind);
              else next.delete(kind);
              setWanted(next);
            }}
          />
        ))}
      </div>
      <Button disabled={!wanted.size} onClick={() => setChoosing(true)}>
        {t("keep_go")}
      </Button>
      {choosing && <FolderDialog title={t("keep_title")} yes={t("auto_yes")} onClose={() => setChoosing(false)} onFolder={begin} />}
    </Card>
  );
}
