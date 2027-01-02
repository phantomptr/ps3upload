import { type ReactNode, useState } from "react";
import { LocalPicker, used } from "./LocalPicker";
import { t } from "./strings";
import { ActionError, Button, Dialog, useAction } from "./ui";

/** Choose a folder here. `onFolder` may fail: the dialog says why and stays. */
export function FolderDialog({
  title = t("choose_folder"),
  yes = t("choose_this"),
  children,
  onFolder,
  onClose,
}: {
  title?: string;
  yes?: string;
  children?: ReactNode;
  onFolder: (path: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [into, setInto] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Dialog
      wide
      title={title}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>{t("cancel")}</Button>
          <Button
            look="primary"
            busy={busy}
            disabled={!into}
            onClick={() => run(async () => {
              used(into!);
              await onFolder(into!);
            })}
          >
            {yes}
          </Button>
        </>
      }
    >
      {children}
      <LocalPicker onFolder={setInto} />
      <ActionError text={error} />
    </Dialog>
  );
}
