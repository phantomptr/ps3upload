import { Copy, RefreshCw, ScrollText } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { notify } from "./notices";
import { t } from "./strings";
import { ActionError, Button, Card, useAction } from "./ui";

/** What happened last, in the engine's own words. */
export function LogCard() {
  const [lines, setLines] = useState<string[] | null>(null);
  const [words, setWords] = useState("");
  const { busy, error, run } = useAction();
  const load = useCallback(() => void run(async () => setLines((await api.log(500)).lines ?? [])), [run]);
  const end = useRef<HTMLPreElement>(null);
  useEffect(() => end.current?.scrollTo(0, end.current.scrollHeight), [lines]);
  const wanted = words.trim().toLowerCase();
  const shown = (lines ?? []).filter((l) => l.toLowerCase().includes(wanted)).join("\n");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown);
    } catch {
      // A page from another computer has no clipboard: mark it, and copy that the old way.
      if (end.current) getSelection()?.selectAllChildren(end.current);
      if (!document.execCommand("copy")) return;
    }
    notify({ tone: "info", title: t("log_copied") });
  };
  return (
    <Card icon={ScrollText} title={t("log_title")}>
      <p className="mb-3 max-w-3xl text-(--muted)">{t("log_about")}</p>
      {!lines ? (
        <Button busy={busy} onClick={load}>
          {t("log_show")}
        </Button>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input type="search" className="field min-w-40 flex-1 rounded-full! sm:max-w-72" aria-label={t("log_find")} placeholder={t("log_find")} value={words} onChange={(e) => setWords(e.target.value)} />
            <Button icon={<RefreshCw size={16} />} busy={busy} onClick={load}>
              {t("files_again")}
            </Button>
            <Button icon={<Copy size={16} />} disabled={!shown} onClick={() => void copy()}>
              {t("log_copy")}
            </Button>
          </div>
          <pre ref={end} dir="ltr" tabIndex={0} className="h-80 overflow-auto rounded-xl border border-(--line) bg-(--color-surface-3) p-4 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {shown || t("log_none")}
          </pre>
        </>
      )}
      <ActionError text={error} />
    </Card>
  );
}
