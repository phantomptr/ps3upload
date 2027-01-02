import { File, Folder } from "lucide-react";
import { useState } from "react";
import { api, type LocalEntry, orMissing } from "./api";
import { isArchive, isPackage, size } from "./format";
import { HowLong, useSize } from "./HowLong";
import { LocalPicker } from "./LocalPicker";
import { placeName } from "./places";
import { t } from "./strings";
import { ActionError, Button, Check, Dialog, useAction } from "./ui";

/** Choose files and folders here and send them into `into` on the PS3. */
export function SendDialog({
  console,
  into,
  packages = false,
  canInstall = true,
  start,
  onClose,
  onSent,
  onArchive,
}: {
  console: string;
  into: string;
  /** Only packages, installed when they arrive. */
  packages?: boolean;
  canInstall?: boolean;
  /** Dropped on the window: chosen already. */
  start?: LocalEntry[];
  onClose: () => void;
  onSent: () => void;
  /** One .zip or .7z was chosen, and what is in it is wanted. */
  onArchive?: (archive: LocalEntry) => void;
}) {
  const [chosen, setChosen] = useState<LocalEntry[]>(start ?? []);
  const [skip, setSkip] = useState(false);
  const [verify, setVerify] = useState(false);
  const [install, setInstall] = useState(packages && canInstall);
  /** What is there already: asked once, then sent when the person says so. */
  const [taken, setTaken] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  const all = useSize(chosen);

  const send = () =>
    run(async () => {
      if (!skip && taken.length === 0) {
        // A folder that is not there yet is made by the first upload.
        const there = await api.files(console, into).catch(orMissing({ entries: [] }));
        const names = new Set(there.entries.map((e) => e.name.toLowerCase()));
        const same = chosen.map((e) => e.name).filter((n) => names.has(n.toLowerCase()));
        setTaken(same);
        if (same.length > 0) return;
      }
      let left = chosen;
      for (const entry of chosen) {
        await api.send(console, entry.path, into, {
          existing: skip ? "skip_same_size" : "replace",
          verify,
          install: install && canInstall && isPackage(entry.name),
        });
        // Should a later one fail, those already queued must not be sent again.
        left = left.filter((e) => e !== entry);
        setChosen(left);
      }
      onSent();
    });

  const [one] = chosen;
  const archive = onArchive && chosen.length === 1 && one && !one.dir && isArchive(one.name) ? one : null;
  return (
    <Dialog
      wide
      title={packages ? t("choose_package") : t("choose_send")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>{t("cancel")}</Button>
          {archive && (
            <Button look={packages ? "primary" : "plain"} disabled={busy} onClick={() => onArchive!(archive)}>
              {t("unpack")}
            </Button>
          )}
          <Button look={packages && archive ? "plain" : "primary"} busy={busy} disabled={chosen.length === 0} onClick={send}>
            {taken.length > 0
              ? t("replace")
              : t("send_count", { count: chosen.length || "" }).trim()}
          </Button>
        </>
      }
    >
      <p className="mb-3 truncate text-(--muted)">{t("choose_send_to", { path: placeName(into) })}</p>
      {start ? (
        <ul className="max-h-72 divide-y divide-(--line) overflow-y-auto rounded-lg border border-(--line)">
          {start.map((entry) => (
            <li key={entry.path} className="flex min-h-10 items-center gap-2.5 px-3">
              {entry.dir ? (
                <Folder size={16} className="shrink-0 text-(--accent)" aria-hidden />
              ) : (
                <File size={16} className="shrink-0 text-(--muted)" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate" title={entry.path}>
                {entry.name}
              </span>
              {!entry.dir && <span className="text-xs text-(--muted)">{size(entry.size)}</span>}
            </li>
          ))}
        </ul>
      ) : (
      <LocalPicker
        chosen={chosen}
        onChosen={(next) => {
          setChosen(next);
          setTaken([]);
        }}
        filter={packages ? (e) => isPackage(e.name) || (!!onArchive && isArchive(e.name)) : undefined}
      />
      )}
      <HowLong console={console} {...all} />
      <fieldset className="mt-3">
        <legend className="sr-only">{t("options")}</legend>
        {!packages && <Check label={t("opt_skip")} checked={skip} onChange={setSkip} />}
        <Check label={t("opt_verify")} checked={verify} onChange={setVerify} />
        {canInstall && (
          <Check label={t("opt_install")} checked={install} onChange={setInstall} />
        )}
      </fieldset>
      {taken.length > 0 && (
        <p role="alert" className="mt-3 break-words text-(--warn)">
          {t("there_already", { names: taken.join(", ") })}
        </p>
      )}
      <ActionError text={error} />
    </Dialog>
  );
}
