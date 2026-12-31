import { Boxes, FolderOpen, Play, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Console, type LocalEntry, type Plugins } from "../api";
import { LocalPicker } from "../LocalPicker";
import { isPlugin } from "../format";
import type { Live } from "../status";
import { t } from "../strings";
import { ActionError, Button, Card, Confirm, Dialog, Notice, Page, useAction } from "../ui";

type File = Pick<LocalEntry, "name" | "path">;

/** Runs somebody's own plugin on the PS3. `dropped`: a file that was dropped on this screen; it is asked about first. */
export function Payloads({ console, live, dropped, onDropped }: { console: Console; live: Live; dropped: File | null; onDropped: () => void }) {
  const [known, setKnown] = useState<Plugins | null>(null);
  const [picking, setPicking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  /** The path of what is being started. */
  const [starting, setStarting] = useState<string | null>(null);
  const go = useAction();
  const stop = useAction();
  const load = useCallback(() => api.plugins(console.id).then(setKnown, () => undefined), [console.id]);
  useEffect(() => void load(), [load]);

  const off = !live.status?.helper || !!live.problem || go.busy || stop.busy;
  const start = async (file: File) => {
    setSaid(null);
    setStarting(file.path);
    try {
      await api.run(console.id, file.path);
      setSaid(t("run_done", { name: file.name }));
    } finally {
      setStarting(null);
      // Also when it failed: the one before was stopped for it.
      await load();
    }
  };
  const last = known?.last;
  return (
    <Page icon={Boxes} title={t("nav_payloads")} about={t("run_about")}>
      <div className="flex flex-col gap-5">
        {live.status && !live.status.helper && <Notice>{t("run_needs")}</Notice>}
        <Card icon={Play} title={t("run_last")}>
          {last ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-48 flex-1">
                <p className="font-medium [overflow-wrap:anywhere]" title={last.path}>
                  <bdi>{last.name}</bdi>
                </p>
                <p className="text-sm text-(--muted)">
                  {t("run_since", { when: new Date(last.at).toLocaleString(document.documentElement.lang || undefined, { dateStyle: "medium", timeStyle: "short" }) })}
                </p>
              </div>
              <Button
                icon={<Square size={16} />}
                busy={stop.busy}
                disabled={off}
                onClick={() =>
                  stop.run(async () => {
                    setSaid(null);
                    await api.run(console.id, null);
                    setSaid(t("run_stopped"));
                    await load();
                  })
                }
              >
                {t("run_stop")}
              </Button>
            </div>
          ) : (
            <p className="text-(--muted)">{t(known ? "run_none" : "games_reading")}</p>
          )}
          <p role="status" className="mt-3 break-words text-(--good) empty:hidden">
            {said}
          </p>
          <ActionError text={go.error ?? stop.error} />
        </Card>
        <Card icon={Boxes} title={t("run_title")}>
          <p className="mb-4 text-(--muted)">{t("run_body")}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button look="primary" icon={<FolderOpen size={16} />} disabled={off} onClick={() => setPicking(true)}>
              {t("run_pick")}
            </Button>
            <p className="text-sm text-(--muted) pointer-coarse:hidden">{t("run_drop")}</p>
          </div>
          {!!known?.used.length && (
            <>
              <h3 className="mt-6 mb-1 font-medium">{t("run_used")}</h3>
              <ul className="divide-y divide-(--line)">
                {known.used.map((file) => (
                  <li key={file.path} className="flex items-center gap-3 py-2">
                    <span className="min-w-0 flex-1 truncate" title={file.path}>
                      <bdi>{file.name}</bdi>
                    </span>
                    <Button
                      icon={<Play size={16} />}
                      busy={starting === file.path}
                      disabled={off}
                      aria-label={`${t("run_go")}: ${file.name}`}
                      onClick={() => void go.run(() => start(file))}
                    >
                      {t("run_go")}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>
      {picking && <Pick off={off} onClose={() => setPicking(false)} onRun={start} />}
      {dropped && (
        <Confirm title={t("run_ask", { name: dropped.name })} body={t("run_body")} yes={t("run_go")} onYes={() => start(dropped)} onClose={onDropped} />
      )}
    </Page>
  );
}

function Pick({ off, onRun, onClose }: { off: boolean; onRun: (file: File) => Promise<void>; onClose: () => void }) {
  const [chosen, setChosen] = useState<LocalEntry | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Dialog
      wide
      title={t("run_title")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            look="primary"
            icon={<Play size={16} />}
            busy={busy}
            disabled={off || !chosen}
            onClick={() =>
              run(async () => {
                await onRun(chosen!);
                onClose();
              })
            }
          >
            {t("run_go")}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-(--muted)">{t("run_only")}</p>
      <LocalPicker
        chosen={chosen ? [chosen] : []}
        // One at a time: the last one ticked.
        onChosen={(all) => setChosen(all.at(-1) ?? null)}
        filesOnly
        filter={(e) => isPlugin(e.name)}
      />
      <ActionError text={error} />
    </Dialog>
  );
}
