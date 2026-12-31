import { ArchiveRestore } from "lucide-react";
import { useRef, useState } from "react";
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
  /** Another try after a failure does not send again what is on its way. */
  const sent = useRef(new Set<string>());
  const begin = async (into: string) => {
    /** All is looked at first: a failure in the middle must not leave half of it on its way. */
    const all: { from: string; user?: string }[] = [];
    if (wanted.has("saves")) {
      // Each user has saves of their own, which would all be called the same.
      for (const user of (await api.saves(console.id)).users) {
        const { entries } = await api.files(console.id, `/dev_hdd0/home/${user}/savedata`).catch(orMissing({ entries: [] }));
        if (!entries.length) continue;
        all.push({ from: `/dev_hdd0/home/${user}/savedata`, user });
      }
    }
    for (const kind of ["photo", "video", "music"] as const) {
      if (!wanted.has(kind)) continue;
      const { entries } = await api.files(console.id, `/dev_hdd0/${kind}`).catch(orMissing({ entries: [] }));
      if (!entries.length) continue;
      all.push({ from: `/dev_hdd0/${kind}` });
    }
    if (!all.length) throw new Error(t("keep_nothing"));
    const day = new Date().toLocaleDateString("sv");
    const folder = (await api.localMkdir(into, `${console.name.replace(/[<>:"/\\|?*]/g, "_").trim() || "PS3"} ${day}`)).path;
    for (const { from, user } of all) {
      if (sent.current.has(`${folder} ${from}`)) continue;
      await api.fetch(console.id, from, user ? (await api.localMkdir(folder, user)).path : folder);
      sent.current.add(`${folder} ${from}`);
    }
    sent.current.clear();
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
