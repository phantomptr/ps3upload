import { Archive, Clapperboard, Disc3, Gamepad2, HardDrive as Icon, Image, type LucideIcon, Music, Package, Save, Sparkles, Usb } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Console, errorText, type Leftover, orMissing } from "../api";
import { size, stamp } from "../format";
import { KeepCard } from "../KeepCard";
import { LargestCard } from "../LargestCard";
import { notify } from "../notices";
import type { Live } from "../status";
import { driveName } from "../places";
import { type Key, t } from "../strings";
import { Button, Card, Confirm, Notice, Page, Skeletons, Spinner } from "../ui";

/** What a person has on the internal drive, by its folders. */
const PLACES: { label: Key; icon: LucideIcon; color: string; paths: string[] }[] = [
  { label: "nav_games", icon: Gamepad2, color: "#0a84ff", paths: ["/dev_hdd0/game"] },
  { label: "games_discs", icon: Disc3, color: "#8b5cf6", paths: ["PS3ISO", "PS2ISO", "PSXISO", "DVDISO", "BDISO"].map((f) => `/dev_hdd0/${f}`) },
  { label: "storage_packages", icon: Package, color: "#f59e0b", paths: ["/dev_hdd0/packages", "/dev_hdd0/vsh/game_pkg"] },
  { label: "nav_saves", icon: Save, color: "#10b981", paths: ["/dev_hdd0/home"] },
  { label: "storage_video", icon: Clapperboard, color: "#ef4444", paths: ["/dev_hdd0/video"] },
  { label: "storage_music", icon: Music, color: "#ec4899", paths: ["/dev_hdd0/music"] },
  { label: "storage_photo", icon: Image, color: "#14b8a6", paths: ["/dev_hdd0/photo"] },
  { label: "storage_temp", icon: Archive, color: "#94a3b8", paths: ["/dev_hdd0/tmp"] },
];

const KINDS = ["package", "waiting", "part", "save", "settings"] as const satisfies Leftover["kind"][];

/** What takes the room on the PS3, and what may go. */
export function Storage({ console, live, openFolder, onSent }: { console: Console; live: Live; openFolder: (path: string) => void; onSent: () => void }) {
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  const [left, setLeft] = useState<Leftover[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [round, setRound] = useState(0);
  const { status, refresh } = live;

  useEffect(() => {
    let on = true;
    void (async () => {
      try {
        const found = await api.leftovers(console.id);
        if (!on) return;
        setLeft(found);
        setProblem(null);
      } catch (e) {
        if (on) setProblem(errorText(e));
        return;
      }
      for (const place of PLACES) {
        // Not measured is not empty: null then.
        let sum: number | null = 0;
        for (const path of place.paths) {
          const bytes: number | null = await api.measure(console.id, path).catch(orMissing({ bytes: 0 })).then((m) => m.bytes, () => null);
          sum = sum === null || bytes === null ? null : sum + bytes;
        }
        if (!on) return;
        setSizes((before) => ({ ...before, [place.label]: sum }));
      }
    })();
    return () => {
      on = false;
    };
  }, [console.id, round]);

  const free = status?.volumes.find((v) => v.path === "/dev_hdd0")?.free ?? 0;
  const used = PLACES.map((p) => ({ ...p, bytes: sizes[p.label] }));
  const total = used.reduce((sum, p) => sum + (p.bytes ?? 0), 0) + free;
  const counting = used.some((p) => p.bytes === undefined);
  const picked = (left ?? []).filter((l) => chosen.has(l.path));
  const gain = picked.reduce((sum, l) => sum + (l.size ?? 0), 0);
  const toggle = useCallback((paths: string[], on: boolean) => {
    setChosen((before) => {
      const next = new Set(before);
      for (const p of paths) if (on) next.add(p); else next.delete(p);
      return next;
    });
  }, []);

  return (
    <Page icon={Icon} title={t("nav_storage")} about={t("storage_about")}>
      {problem && (
        <div className="mb-4">
          <Notice action={<Button onClick={() => setRound((n) => n + 1)}>{t("retry")}</Button>}>{problem}</Notice>
        </div>
      )}
      <div className="grid gap-4">
        <Card title={t("storage_used")} icon={Icon}>
          <div className="flex h-5 overflow-hidden rounded-full bg-(--color-surface-3)" aria-hidden>
            {total > 0 &&
              used.map((p) => (
                <span key={p.label} className="h-full transition-[width] duration-500" style={{ width: `${((p.bytes ?? 0) / total) * 100}%`, background: p.color }} />
              ))}
          </div>
          <ul className="mt-4 grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
            {used.map((p) => (
              <li key={p.label}>
                <button
                  type="button"
                  onClick={() => openFolder(p.paths[0]!)}
                  className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-3 rounded-(--radius-field) px-2 text-start hover:bg-(--hover)"
                >
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
                  <p.icon size={16} aria-hidden className="shrink-0 text-(--muted)" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(p.label)}</span>
                  <span className="font-medium tabular-nums">{p.bytes === undefined ? <Spinner /> : <bdi>{p.bytes === null ? "–" : size(p.bytes)}</bdi>}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-(--line) pt-4">
            {status?.volumes.map((v) => {
              const Drive = v.path.startsWith("/dev_hdd") ? Icon : Usb;
              return (
                <button key={v.path} type="button" onClick={() => openFolder(v.path)} className="chip min-h-9 gap-2 px-4 text-sm">
                  <Drive size={15} aria-hidden className="text-(--muted)" />
                  <span className="font-medium">{driveName(v.path)}</span>
                  <span className="text-(--muted)">{t("free", { size: size(v.free) })}</span>
                </button>
              );
            })}
            {counting && !problem && <span className="text-xs text-(--muted)">{t("storage_counting")}</span>}
          </div>
        </Card>

        <LargestCard console={console.id} openFolder={openFolder} />

        <Card title={t("tidy_title")} icon={Sparkles}>
          {!left && !problem && (
            <div className="grid gap-2">
              <Skeletons count={3} className="h-11" />
            </div>
          )}
          {left?.length === 0 && <p className="text-(--muted)">{t("tidy_none")}</p>}
          {!!left?.length && (
            <>
              <p className="mb-4 text-(--muted)">{t("tidy_body")}</p>
              {KINDS.map((kind) => {
                const some = left.filter((l) => l.kind === kind);
                if (some.length === 0) return null;
                const all = some.every((l) => chosen.has(l.path));
                return (
                  <section key={kind} className="mb-4">
                    <label className="flex min-h-10 cursor-pointer items-center gap-3 font-medium">
                      <input type="checkbox" className="size-4 accent-(--color-accent)" checked={all} onChange={(e) => toggle(some.map((l) => l.path), e.target.checked)} />
                      {t(`tidy_${kind}`)}
                    </label>
                    <ul className="ms-7 divide-y divide-(--line)">
                      {some.map((l) => (
                        <li key={l.path}>
                          <label className="flex min-h-10 cursor-pointer items-center gap-3 py-1">
                            <input type="checkbox" className="size-4 shrink-0 accent-(--color-accent)" checked={chosen.has(l.path)} onChange={(e) => toggle([l.path], e.target.checked)} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate" title={l.path}>
                                {l.name}
                              </span>
                              <bdi className="block text-xs text-(--muted)">{stamp(l.modified)}</bdi>
                            </span>
                            {l.size !== null && <bdi className="text-(--muted) tabular-nums">{size(l.size)}</bdi>}
                          </label>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
              <Button look="danger" disabled={picked.length === 0} onClick={() => setAsking(true)}>
                {t("tidy_go", { count: picked.length, size: size(gain) })}
              </Button>
            </>
          )}
        </Card>

        <KeepCard console={console} onSent={onSent} />
      </div>
      {asking && (
        <Confirm
          title={t("delete_many", { count: picked.length })}
          body={t("delete_many_body")}
          yes={t("delete")}
          onYes={async () => {
            try {
              await api.tidyUp(console.id, picked.map((l) => l.path));
              notify({ tone: "good", title: t("tidy_done", { size: size(gain) }) });
              setChosen(new Set());
              setLeft(null);
            } finally {
              // After a failure what is left of it stays chosen.
              setRound((n) => n + 1);
              void refresh();
            }
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </Page>
  );
}
