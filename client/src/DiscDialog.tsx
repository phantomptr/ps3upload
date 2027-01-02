import { Disc3 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, orMissing, type DiscInfo, type LocalEntry, type System } from "./api";
import { isDisc, size } from "./format";
import { SYSTEMS } from "./library";
import { HowLong } from "./HowLong";
import { LocalPicker } from "./LocalPicker";
import { driveName } from "./places";
import { t } from "./strings";
import { ActionError, Button, Check, Dialog, Spinner, useAction } from "./ui";

/** Where a PS3's tools look for them, on every drive. */
const FOLDERS: Record<Exclude<System, "unknown">, string> = {
  ps3: "PS3ISO",
  ps2: "PS2ISO",
  ps1: "PSXISO",
  dvd: "DVDISO",
  bd: "BDISO",
};
type Kind = keyof typeof FOLDERS;
/** FAT32, which USB drives for the PS3 have. */
const MOST = 0xffff_ffff;

interface Row {
  entry: LocalEntry;
  info: DiscInfo | null;
  kind: Kind;
}

/** The name without its endings: a `.cue` and the parts of a large image belong to the same disc. */
const stem = (name: string) => name.toLowerCase().replace(/\.(iso(\.\d{1,2})?|bin|cue|img)$/, "");

/** Sends disc images: looks what each one is, and puts it into the folder for its kind. */
export function DiscDialog({
  console,
  drives: all,
  start,
  onClose,
  onSent,
}: {
  console: string;
  drives: { path: string; free: number }[];
  /** Dropped on the window: chosen already. */
  start?: LocalEntry[];
  onClose: () => void;
  onSent: () => void;
}) {
  // The internal one first: it takes files of every size.
  const drives = all.toSorted((a, b) => Number(b.path === "/dev_hdd0") - Number(a.path === "/dev_hdd0"));
  const [chosen, setChosen] = useState<LocalEntry[]>(start ?? []);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [drive, setDrive] = useState(drives[0]?.path ?? "/dev_hdd0");
  const [verify, setVerify] = useState(false);
  const [taken, setTaken] = useState<string[]>([]);
  const { busy, error, run } = useAction();

  const look = () =>
    run(async () => {
      const next: Row[] = [];
      for (const entry of chosen) {
        const info = /\.(cue|iso\.[1-9]\d?)$/i.test(entry.name) ? null : (await api.inspectDisc(entry.path)).info;
        const kind = info && info.system !== "unknown" ? info.system : /\.(bin|cue|img)$/i.test(entry.name) ? "ps1" : "ps3";
        next.push({ entry, info, kind });
      }
      // A .cue or a later part goes where its disc goes.
      setRows(next.map((r) => (r.info ? r : { ...r, kind: next.find((o) => o.info && stem(o.entry.name) === stem(r.entry.name))?.kind ?? r.kind })));
    });

  // They are chosen already: straight to what they are.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (start && look()), []);

  const room = drives.find((d) => d.path === drive)?.free;
  const total = (rows ?? []).reduce((sum, r) => sum + r.entry.size, 0);
  const large = drive.startsWith("/dev_hdd") ? undefined : rows?.find((r) => r.entry.size > MOST && (r.kind === "ps2" || !/\.iso$/i.test(r.entry.name)));
  const split = !drive.startsWith("/dev_hdd") && !!rows?.some((r) => r.entry.size > MOST);
  const full = room !== undefined && room > 0 && total > room;

  const send = () =>
    run(async () => {
      if (!rows) return;
      if (taken.length === 0) {
        const same: string[] = [];
        for (const kind of new Set(rows.map((r) => r.kind))) {
          const there = await api.files(console, `${drive}/${FOLDERS[kind]}`).catch(orMissing({ entries: [] }));
          const names = new Set(there.entries.map((e) => e.name.toLowerCase()));
          same.push(...rows.filter((r) => r.kind === kind && ["", ".0"].some((end) => names.has(r.entry.name.toLowerCase() + end))).map((r) => r.entry.name));
        }
        setTaken(same);
        if (same.length > 0) return;
      }
      let left = rows;
      for (const row of rows) {
        await api.send(console, row.entry.path, `${drive}/${FOLDERS[row.kind]}`, { existing: "replace", verify, install: false });
        // Should a later one fail, those already queued must not be sent again.
        left = left.filter((r) => r !== row);
        setRows(left);
      }
      onSent();
    });

  return (
    <Dialog
      wide
      title={t("send_disc")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button disabled={busy} onClick={rows && !start ? () => (setRows(null), setTaken([])) : onClose}>{t(rows && !start ? "back" : "cancel")}</Button>
          {rows ? (
            <Button look="primary" busy={busy} disabled={!!large || full} onClick={send}>
              {taken.length > 0 ? t("replace") : t("send_count", { count: rows.length })}
            </Button>
          ) : (
            <Button look="primary" busy={busy} disabled={chosen.length === 0} onClick={look}>
              {t("next")}
            </Button>
          )}
        </>
      }
    >
      {!rows && (
        <>
          <p className="mb-3 text-(--muted)">{t("send_disc_body")}</p>
          {start ? (
            <p className="mb-2 [overflow-wrap:anywhere]">{start.map((e) => e.name).join(", ")}</p>
          ) : (
            <LocalPicker chosen={chosen} onChosen={setChosen} filter={(e) => isDisc(e.name)} filesOnly />
          )}
        </>
      )}
      {rows && (
        <>
          <ul className="divide-y divide-(--line) rounded-(--radius-field) border border-(--line)">
            {rows.map((r, i) => (
              <li key={r.entry.path} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                {busy ? <Spinner /> : <Disc3 size={18} aria-hidden className="shrink-0 text-(--accent)" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" title={r.entry.path}>
                    {r.info?.title ?? r.entry.name}
                  </p>
                  <p className="truncate text-xs text-(--muted)">{[r.info?.id, size(r.entry.size), r.info?.title && r.entry.name].filter(Boolean).join(" · ")}</p>
                </div>
                <select
                  className="field w-auto! rounded-full! py-1!"
                  aria-label={t("disc_kind", { name: r.entry.name })}
                  value={r.kind}
                  onChange={(e) => {
                    const kind = e.target.value as Kind;
                    setRows(rows.map((o, n) => (n === i ? { ...o, kind } : o)));
                    setTaken([]);
                  }}
                >
                  {(Object.keys(FOLDERS) as Kind[]).map((k) => (
                    <option key={k} value={k}>
                      {SYSTEMS[k]}
                    </option>
                  ))}
                </select>
                {r.info?.encrypted && <p className="w-full text-xs text-(--warn)">{t("disc_encrypted")}</p>}
              </li>
            ))}
          </ul>
          <label className="mt-4 block">
            <span className="mb-1 block font-medium">{t("disc_drive")}</span>
            <select
              className="field"
              value={drive}
              onChange={(e) => {
                setDrive(e.target.value);
                setTaken([]);
              }}
            >
              {drives.map((d) => (
                <option key={d.path} value={d.path}>
                  {driveName(d.path)} · {t("free", { size: size(d.free) })}
                </option>
              ))}
            </select>
          </label>
          <HowLong console={console} bytes={total} files={rows.length} />
          <Check label={t("opt_verify")} checked={verify} onChange={setVerify} />
          {split && !large && <p className="mt-2 text-(--muted)">{t("disc_split")}</p>}
          {large && <p role="alert" className="mt-2 text-(--warn)">{t("disc_too_big", { name: large.entry.name })}</p>}
          {full && !large && <p role="alert" className="mt-2 text-(--warn)">{t("no_room", { size: size(total), free: size(room) })}</p>}
          {taken.length > 0 && (
            <p role="alert" className="mt-3 break-words text-(--warn)">
              {t("there_already", { names: taken.join(", ") })}
            </p>
          )}
        </>
      )}
      <ActionError text={error} />
    </Dialog>
  );
}
