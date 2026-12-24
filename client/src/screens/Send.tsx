import { FolderUp, PackagePlus, Send as Icon } from "lucide-react";
import { useState } from "react";
import type { Console } from "../api";
import { SendDialog } from "../SendDialog";
import type { Live } from "../status";
import { t } from "../strings";
import { Button, Card, Page } from "../ui";

const PACKAGES = "/dev_hdd0/packages";

export function Send({
  console,
  live,
  path,
  onSent,
}: {
  console: Console;
  live: Live;
  path: string;
  onSent: () => void;
}) {
  const [open, setOpen] = useState<"package" | "files" | null>(null);
  const { status } = live;
  const only = status?.can_install === false;
  // The root is a list of drives: nothing goes there.
  const into = path === "/" ? "/dev_hdd0" : path;
  return (
    <Page icon={Icon} title={t("nav_install")} about={t("send_about")}>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card icon={PackagePlus} title={t(only ? "send_package_only" : "send_package")}>
          <p className="mb-4 text-(--muted)">
            {t(
              only
                ? "send_package_only_body"
                : status?.helper
                  ? "send_package_stream_body"
                  : "send_package_body",
            )}
          </p>
          <Button look="primary" icon={<PackagePlus size={16} />} onClick={() => setOpen("package")}>
            {t("choose_package")}
          </Button>
        </Card>
        <Card icon={FolderUp} title={t("send_files")}>
          <p className="mb-4 text-(--muted)">{t("send_files_body", { path: into })}</p>
          <Button icon={<FolderUp size={16} />} onClick={() => setOpen("files")}>
            {t("choose_files")}
          </Button>
        </Card>
      </div>
      {open && (
        <SendDialog
          console={console.id}
          into={open === "package" ? PACKAGES : into}
          packages={open === "package"}
          canInstall={!only}
          onClose={() => setOpen(null)}
          onSent={onSent}
        />
      )}
    </Page>
  );
}
