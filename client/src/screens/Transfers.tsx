import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  ArrowUpToLine,
  CircleAlert,
  CircleCheck,
  Copy,
  Pause,
  Play,
  Send,
  X,
} from "lucide-react";
import { useState } from "react";
import { api, type Console, type Transfer } from "../api";
import { baseName, duration, place, size } from "../format";
import { PaceBar } from "../Pace";
import { t } from "../strings";
import { ActionError, Button, Confirm, Empty, IconButton, Page, Spinner, useAction } from "../ui";
import { go } from "../nav";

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
  const now = transfers.filter((j) => j.status === "running");
  // Only what is under way or comes next; a stopped one goes on when somebody wants it.
  const coming = transfers.filter((j) => j.status === "running" || j.status === "queued");
  /** The PS3s of this list, and the first that something is on its way to. */
  const there = [...new Set(transfers.map((j) => j.console))];
  const first = there.findIndex((id) => coming.some((j) => j.console === id));
  const speed = now[0]?.bytes_per_second;
  // The engine adds up what waits; a download is known when it starts.
  const known = coming.every((j) => j.bytes_total > 0);
  const rest = coming.reduce((n, j) => n + j.bytes_total - j.bytes_done, 0);
  const groups = [
    [t("group_now"), now],
    [t("group_stopped"), transfers.filter((j) => j.status === "failed" || j.status === "paused")],
    [t("group_next"), transfers.filter((j) => j.status === "queued").toSorted((a, b) => (a.turn ?? 0) - (b.turn ?? 0))],
    [t("group_over"), done.toReversed()],
  ] as const;
  return (
    <Page
      icon={Activity}
      title={t("nav_activity")}
      about={t("activity_about")}
      actions={
        done.length > 0 && (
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
        )
      }
    >
      <ActionError text={clear.error} />
      {there.map((id, n) => (
        <PaceBar key={id} console={id} name={there.length > 1 ? consoles.find((c) => c.id === id)?.name : undefined} coming={coming.some((j) => j.console === id)} limits={n === first} />
      ))}
      {coming.length > 1 && known && speed && rest > 0 ? (
        <p className="mb-5 text-(--muted)">{t("activity_left", { time: duration(rest / speed) })}</p>
      ) : null}
      {transfers.length === 0 && (
        <Empty icon={Activity} title={t("none_yet")} body={t("none_yet_body")}>
          <Button look="primary" icon={<Send size={16} />} onClick={() => go("send")}>
            {t("nav_install")}
          </Button>
        </Empty>
      )}
      <div className="space-y-7">
        {groups.map(
          ([title, jobs]) =>
            jobs.length > 0 && (
              <section key={title}>
                <h2 className="mb-2.5 flex items-center gap-2 px-1 text-[0.6875rem] font-medium tracking-[0.08em] text-(--muted) uppercase">
                  {title}
                  <span className="rounded-full bg-(--color-surface-3) px-2 leading-5 tabular-nums">{jobs.length}</span>
                </h2>
                <ul className="flex flex-col gap-3">
                  {jobs.map((j, n) => (
                    <Item
                      key={j.id}
                      canGoFirst={j.status === "queued" && n > 0}
                      job={j}
                      console={consoles.length > 1 ? consoles.find((c) => c.id === j.console) : undefined}
                      onChange={onChange}
                    />
                  ))}
                </ul>
              </section>
            ),
        )}
      </div>
    </Page>
  );
}

const COLOR: Partial<Record<Transfer["status"], string>> = {
  done: "text-(--good)",
  failed: "text-(--bad)",
  paused: "text-(--warn)",
};

function Item({
  job,
  canGoFirst,
  console,
  onChange,
}: {
  job: Transfer;
  canGoFirst: boolean;
  console?: Console;
  onChange: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const [asks, setAsks] = useState(false);
  const act = (what: () => Promise<unknown>) =>
    run(async () => {
      await what();
      await onChange();
    });
  const Icon = { upload: ArrowUpFromLine, download: ArrowDownToLine, copy: Copy }[job.kind];
  const running = job.status === "running";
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
    <li className={`card p-4 ${running ? "border-(--color-accent)/50!" : ""}`}>
      <div className="flex items-center gap-3">
        <span
          className={`grid size-10 shrink-0 place-items-center rounded-full ${
            running ? "bg-(--color-accent-soft) text-(--accent)" : `bg-(--color-surface-3) ${COLOR[job.status] ?? "text-(--muted)"}`
          }`}
        >
          {running ? (
            <Spinner />
          ) : job.status === "done" ? (
            <CircleCheck size={18} aria-hidden />
          ) : job.status === "failed" ? (
            <CircleAlert size={18} aria-hidden />
          ) : (
            <Icon size={18} aria-hidden />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={job.source}>
            {name}
          </div>
          <div className="truncate text-xs text-(--muted)" title={job.dest}>
            {t("to", { path: place(job.dest) })}
            {console && ` · ${console.name}`}
          </div>
        </div>
        <span role="status" className={`text-sm tabular-nums ${COLOR[job.status] ?? "text-(--muted)"}`}>
          {running && planned
            ? `${Math.floor((job.bytes_done / Math.max(1, job.bytes_total)) * 100)}%`
            : t(`st_${job.status}`)}
        </span>
        {canGoFirst && (
          <IconButton label={`${t("send_first")}: ${name}`} disabled={busy} onClick={() => act(() => api.act(job.id, "first"))}>
            <ArrowUpToLine size={17} />
          </IconButton>
        )}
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
          onClick={() => (!isOver(job) && job.bytes_done > 0 ? setAsks(true) : act(() => (isOver(job) ? forget(job) : api.act(job.id, "cancel"))))}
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
      {asks && (
        <Confirm
          title={t("cancel_ask")}
          body={t("cancel_body", { name })}
          yes={t("cancel_yes")}
          onYes={async () => {
            // It may have come to its end meanwhile.
            await api.act(job.id, "cancel").finally(onChange);
          }}
          onClose={() => setAsks(false)}
        />
      )}
    </li>
  );
}
