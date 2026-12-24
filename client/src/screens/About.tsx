import { Bug, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { t } from "../strings";
import { ActionError, Button, Dialog, useAction } from "../ui";
import { newerVersion, RELEASES } from "../update";

/** The version, a look for a newer one, and the bug report. */
export function About({ newer, onClose }: { newer: string | null; onClose: () => void }) {
  const [version, setVersion] = useState<string | null>(null);
  const [found, setFound] = useState<string | null | undefined>(newer ?? undefined);
  const [saved, setSaved] = useState<string | null>(null);
  const look = useAction();
  const report = useAction();

  useEffect(() => {
    api.version().then(
      (v) => setVersion(v.version),
      () => undefined,
    );
  }, []);

  return (
    <Dialog title="PS3Upload" onClose={onClose} footer={<Button onClick={onClose}>{t("close")}</Button>}>
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1">{version && t("about_version", { version })}</p>
        <Button
          icon={<RefreshCw size={16} />}
          busy={look.busy}
          disabled={!version}
          onClick={() => look.run(async () => setFound(await newerVersion(version!)))}
        >
          {t("update_check")}
        </Button>
      </div>
      <p role="status" className="mt-2">
        {found === null && t("update_none")}
        {found && (
          <>
            {t("update_found", { version: found })}{" "}
            <a className="text-(--accent) underline" href={RELEASES} target="_blank" rel="noreferrer">
              {t("update_get")}
            </a>
          </>
        )}
      </p>
      <ActionError text={look.error} />

      <h2 className="mt-5 mb-1 border-t border-(--line) pt-5 font-semibold">{t("report_title")}</h2>
      <p className="mb-3 text-(--muted)">{t("report_body")}</p>
      <Button
        icon={<Bug size={16} />}
        busy={report.busy}
        onClick={() => report.run(async () => setSaved((await api.report()).path))}
      >
        {t("report_save")}
      </Button>
      <p role="status" className="mt-2 break-words">
        {saved && t("report_saved", { path: saved })}
      </p>
      <ActionError text={report.error} />

      <h2 className="mt-5 mb-1 border-t border-(--line) pt-5 font-semibold">{t("mcp_title")}</h2>
      <p className="mb-2 text-(--muted)">{t("mcp_body")}</p>
      <code className="block rounded-lg bg-(--hover) px-3 py-2 select-all">{location.origin}/mcp</code>
    </Dialog>
  );
}
