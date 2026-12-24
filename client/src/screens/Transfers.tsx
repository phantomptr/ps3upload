import { ArrowDownToLine, ArrowUpFromLine, Pause, Play, X } from "lucide-react";
import { api, type Console, type Transfer } from "../api";
import { baseName, duration, size } from "../format";
import { t } from "../strings";
import { ActionError, Button, IconButton, useAction } from "../ui";

const isOver = (j: Transfer) => ["done", "failed", "cancelled"].includes(j.status);
/** The engine wants a failed one cancelled first when it left something on the PS3. */
const forget = (j: Transfer) =>
  api.forget(j.id).catch(async (e) => {
    if (j.status !== "failed") throw e;
    await api.act(j.id, "cancel");
  });

export function Transfers({
  transfers,
  consoles,
  onChange,
}: {
  transfers: Transfer[];
  consoles: Console[];
  onChange: () => Promise<void>;
}) {
  const clear = useAction();
  const done = transfers.filter((j) => j.status === "done" || j.status === "cancelled");
  // What runs and waits, in order; then what is over, newest first.
  const shown = [
    ...transfers.filter((j) => !isOver(j)),
    ...transfers.filter(isOver).toReversed(),
  ];
  return (
    <div className="flex flex-col gap-4">
      <header className="flex min-h-9 items-center gap-3">
        <h1 className="flex-1 text-2xl font-semibold">{t("tab_transfers")}</h1>
        {done.length > 0 && (
          <Button
            busy={clear.busy}
            onClick={() =>
              clear.run(async () => {
                await Promise.all(done.map((j) => api.forget(j.id)));
                await onChange();
              })
            }
          >
            {t("clear_done")}
          </Button>
        )}
      </header>
      <ActionError text={clear.error} />
      {shown.length === 0 && (
        <div className="card p-10 text-center">
          <p className="font-medium">{t("none_yet")}</p>
          <p className="mt-1 text-(--muted)">{t("none_yet_body")}</p>
        </div>
      )}
      <ul className="flex flex-col gap-3">
        {shown.map((j) => (
          <Item
            key={j.id}
            job={j}
            console={consoles.length > 1 ? consoles.find((c) => c.id === j.console) : undefined}
            onChange={onChange}
          />
        ))}
      </ul>
    </div>
  );
}

const COLOR: Partial<Record<Transfer["status"], string>> = {
  done: "text-(--good)",
  failed: "text-(--bad)",
  paused: "text-(--warn)",
};

function Item({
  job,
  console,
  onChange,
}: {
  job: Transfer;
  console?: Console;
  onChange: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const act = (what: () => Promise<unknown>) =>
    run(async () => {
      await what();
      await onChange();
    });
  const Icon = job.kind === "upload" ? ArrowUpFromLine : ArrowDownToLine;
  const name = baseName(job.source);
  const planned = job.files_total > 0;
  const left = job.bytes_per_second
    ? (job.bytes_total - job.bytes_done) / job.bytes_per_second
    : null;
  const facts = [
    job.files_total > 1 && t("files_of", { done: job.files_done, total: job.files_total }),
    planned &&
      (job.status === "done"
        ? size(job.bytes_total)
        : `${size(job.bytes_done)} / ${size(job.bytes_total)}`),
    job.bytes_per_second && `${size(job.bytes_per_second)}/s`,
    left !== null && left > 0 && t("left", { time: duration(left) }),
    job.skipped > 0 && t("skipped", { count: job.skipped }),
    job.links > 0 && t("links", { count: job.links }),
  ].filter(Boolean);
  return (
    <li className="card p-4">
      <div className="flex items-center gap-3">
        <Icon size={18} className="shrink-0 text-(--muted)" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={job.source}>
            {name}
          </div>
          <div className="truncate text-xs text-(--muted)" title={job.dest}>
            {t("to", { path: job.dest })}
            {console && ` · ${console.name}`}
          </div>
        </div>
        <span role="status" className={COLOR[job.status] ?? "text-(--muted)"}>
          {t(`st_${job.status}`)}
        </span>
        {(job.status === "running" || job.status === "queued") && (
          <IconButton
            label={`${t("pause")}: ${name}`}
            disabled={busy}
            onClick={() => act(() => api.act(job.id, "pause"))}
          >
            <Pause size={17} />
          </IconButton>
        )}
        {(job.status === "paused" || job.status === "failed") && (
          <IconButton
            label={`${t("resume")}: ${name}`}
            disabled={busy}
            onClick={() => act(() => api.act(job.id, "resume"))}
          >
            <Play size={17} />
          </IconButton>
        )}
        <IconButton
          label={`${isOver(job) ? t("clear") : t("cancel_transfer")}: ${name}`}
          disabled={busy}
          onClick={() => act(() => (isOver(job) ? forget(job) : api.act(job.id, "cancel")))}
        >
          <X size={17} />
        </IconButton>
      </div>
      {!isOver(job) && (
        <progress
          className="mt-3"
          aria-label={name}
          max={Math.max(1, job.bytes_total)}
          value={job.bytes_done}
        />
      )}
      <div className="mt-2 flex flex-wrap gap-x-3 text-xs text-(--muted) tabular-nums">
        {job.status === "running" && !planned && <span>{t("preparing")}</span>}
        {facts.map((fact) => (
          <span key={String(fact)}>{fact}</span>
        ))}
        {job.current && job.files_total > 1 && (
          <span className="min-w-0 truncate">{job.current}</span>
        )}
      </div>
      {job.message && (
        <p className={`mt-2 break-words ${job.status === "failed" ? "text-(--bad)" : ""}`}>
          {job.message}
        </p>
      )}
      <ActionError text={error} />
    </li>
  );
}
