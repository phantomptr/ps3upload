import { useState } from "react";
import { api, type LocalEntry } from "./api";
import { isPackage } from "./format";
import { LocalPicker } from "./LocalPicker";
import { t } from "./strings";
import { ActionError, Button, Check, Dialog, useAction } from "./ui";

/** Choose files and folders here and send them into `into` on the PS3. */
export function SendDialog({
  console,
  into,
  packages = false,
  canInstall = true,
  onClose,
  onSent,
}: {
  console: string;
  into: string;
  /** Only packages, installed when they arrive. */
  packages?: boolean;
  canInstall?: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const [chosen, setChosen] = useState<LocalEntry[]>([]);
  const [skip, setSkip] = useState(false);
  const [verify, setVerify] = useState(false);
  const [install, setInstall] = useState(packages && canInstall);
  /** What is there already: asked once, then sent when the person says so. */
  const [taken, setTaken] = useState<string[]>([]);
  const { busy, error, run } = useAction();

  const send = () =>
    run(async () => {
      if (!skip && taken.length === 0) {
        const there = await api.files(console, into).catch((e) => {
          // The packages folder is made by the first upload.
          if (packages) return { entries: [] };
          throw e;
        });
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
          install: install && isPackage(entry.name),
        });
        // Should a later one fail, those already queued must not be sent again.
        left = left.filter((e) => e !== entry);
        setChosen(left);
      }
      onSent();
    });

  return (
    <Dialog
      title={packages ? t("choose_package") : t("choose_send")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button look="primary" busy={busy} disabled={chosen.length === 0} onClick={send}>
            {taken.length > 0
              ? t("replace")
              : t("send_count", { count: chosen.length || "" }).trim()}
          </Button>
        </>
      }
    >
      <p className="mb-3 truncate text-(--muted)">{t("choose_send_to", { path: into })}</p>
      <LocalPicker
        chosen={chosen}
        onChosen={(next) => {
          setChosen(next);
          setTaken([]);
        }}
        filter={packages ? (e) => isPackage(e.name) : undefined}
      />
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
