import {
  Bot,
  Check as Tick,
  ChevronDown,
  Copy,
  History,
  MessageCircle,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SquareTerminal,
  Trash2,
  Webhook,
  Wrench,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText } from "../api";
import {
  type Access,
  addCommand,
  type Agent,
  type AgentId,
  AGENTS,
  type Agents,
  addressOf,
  byHand,
  byScreen,
  type Calls,
  canTry,
  checkCommand,
  curl,
  cursorSettings,
  desktopSettings,
  type Does,
  geminiCommand,
  isHere,
  matches,
  PROGRAM,
  type Route,
  routes,
  type State,
  stateOf,
  type Take,
  type Tool,
  tools,
} from "../mcp";
import { asked, go, SCREENS, type Screen } from "../nav";
import { type Key, t } from "../strings";
import { ActionError, Badge, Button, Card, Check, Chip, Empty, IconButton, Notice, Page, Skeletons, type Tone, useAction } from "../ui";

const TABS = [
  ["connect", "mcp_tab_connect", Plug],
  ["tools", "mcp_tab_tools", Wrench],
  ["api", "mcp_tab_api", Webhook],
  ["recent", "mcp_tab_recent", History],
] as const;
type Tab = (typeof TABS)[number][0];

const GUIDE = "https://github.com/phantomptr/ps3upload/blob/main/docs/MCP.md";
const NOTE = "text-xs text-(--muted)";

const openTab = (): Tab => TABS.find(([tab]) => tab === asked("tab"))?.[0] ?? "connect";

/** For AI assistants and people's own scripts: adding PS3Upload to them, what they can use, and what they did. */
export function Mcp({ console }: { console: Console | undefined }) {
  const [tab, setTab] = useState(openTab);
  /** The app on a phone answers to its own screen only. */
  const [closed, setClosed] = useState(false);
  const [access, setAccess] = useState<Access | null>(null);
  useEffect(() => {
    const changed = () => setTab(openTab());
    window.addEventListener("hashchange", changed);
    void api.version().then((v) => setClosed(v.private), () => undefined);
    void api.assistants.access().then(setAccess, () => undefined);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  return (
    <Page icon={Plug} title={t("nav_mcp")} about={t("mcp_about")}>
      <div className="mb-5 flex max-w-full gap-2 overflow-x-auto p-0.5">
        {TABS.map(([one, label, Icon]) => (
          <Chip key={one} on={tab === one} icon={<Icon size={16} aria-hidden />} onClick={() => go("mcp", { tab: one })}>
            {t(label)}
          </Chip>
        ))}
      </div>
      {tab === "connect" && (closed ? <Empty icon={Plug} title={t("mcp_phone_title")} body={t("mcp_phone")} /> : <Connect access={access} onAccess={setAccess} />)}
      {tab === "tools" && <Tools key={String(access?.read_only)} looks={!!access?.read_only} />}
      {tab === "api" && <Api console={console} />}
      {tab === "recent" && <Recent />}
    </Page>
  );
}

// ---- small things ----

/** Something to copy. Code goes from left to right in every language; `words` are what a person would say. */
function CopyBlock({ text, label, words = false }: { text: string; label?: string; words?: boolean }) {
  const [copied, setCopied] = useState(false);
  const shown = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // A page from another computer has no clipboard: mark it, and copy that the old way.
      if (shown.current) getSelection()?.selectAllChildren(shown.current);
      setCopied(document.execCommand("copy"));
    }
  };
  return (
    <div className="min-w-0">
      {label && <p className={`mb-1 ${NOTE}`}>{label}</p>}
      <div className="flex items-start gap-1 rounded-(--radius-field) bg-(--color-surface-3) py-1 ps-3 pe-1">
        <pre
          ref={shown}
          dir={words ? "auto" : "ltr"}
          className={`min-w-0 flex-1 self-center py-1 text-start text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${words ? "font-sans" : "font-mono"}`}
        >
          {text}
        </pre>
        <IconButton label={t(copied ? "mcp_copied" : "mcp_copy")} onClick={() => void copy()}>
          {copied ? <Tick size={16} className="text-(--good)" /> : <Copy size={16} />}
        </IconButton>
      </div>
      <span role="status" className="sr-only">
        {copied && t("mcp_copied")}
      </span>
    </div>
  );
}

function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="group -mb-1.5">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 text-xs font-medium text-(--muted) hover:text-(--text) [&::-webkit-details-marker]:hidden">
        <ChevronDown size={14} aria-hidden className="shrink-0 -rotate-90 transition-transform group-open:rotate-0 rtl:rotate-90 rtl:group-open:rotate-0" />
        {title}
      </summary>
      <div className="pt-1 pb-3">{children}</div>
    </details>
  );
}

const DOES: Record<Does, [Key, Tone]> = {
  reads: ["mcp_reads", "good"],
  changes: ["mcp_changes", "idle"],
  loses: ["mcp_loses", "warn"],
};

function DoesBadge({ does }: { does: Does }) {
  const [label, tone] = DOES[does];
  return <Badge tone={tone}>{t(label)}</Badge>;
}

/** What the engine writes, in English; `names` in it stand out. */
const English = ({ text }: { text: string }) => text.split("`").map((part, i) => (i % 2 ? <code key={i} className="font-mono text-[0.92em]">{part}</code> : part));

function Takes({ takes }: { takes: Take[] }) {
  return (
    <dl dir="ltr" lang="en" className="grid gap-1.5 text-start text-xs">
      {takes.map((p) => (
        <div key={p.name} className="min-w-0 [overflow-wrap:anywhere]">
          <dt className="inline font-mono font-semibold">
            {p.name}
            {p.needed && <span className="ms-1.5 font-sans font-normal text-(--accent)">{t("mcp_needed")}</span>}
          </dt>
          <dd className="ms-2 inline text-(--muted)">
            <English text={p.about} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="relative min-w-44 flex-1 sm:max-w-72">
      <Search size={16} aria-hidden className="absolute start-3.5 top-1/2 -translate-y-1/2 text-(--muted)" />
      <input type="search" className="field rounded-full! ps-10!" aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const LIMITS = ["all", "reads", "changes", "loses"] as const;
type Limit = (typeof LIMITS)[number];

/** Which of them: all, or those that do one kind of thing. */
function Limits({ limit, onLimit, count }: { limit: Limit; onLimit: (limit: Limit) => void; count: (limit: Limit) => number }) {
  return (
    <div className="flex max-w-full gap-2 overflow-x-auto p-0.5">
      {LIMITS.map((one) => (
        <Chip key={one} on={limit === one} count={count(one)} onClick={() => onLimit(one)}>
          {t(one === "all" ? "games_all" : DOES[one][0])}
        </Chip>
      ))}
    </div>
  );
}

/** Asks for something once, and again when `retry` is pressed. */
function useAsked<T>(ask: () => Promise<T>): { value: T | null; problem: string | null; again: () => void } {
  const [value, setValue] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const what = useRef(ask);
  const again = useCallback(() => {
    setProblem(null);
    what.current().then(setValue, (e) => setProblem(errorText(e) || t("engine_gone")));
  }, []);
  useEffect(again, [again]);
  return { value, problem, again };
}

function Trouble({ problem, again }: { problem: string; again: () => void }) {
  return <Notice action={<Button onClick={again}>{t("retry")}</Button>}>{problem}</Notice>;
}

// ---- connect ----

function Connect({ access, onAccess }: { access: Access | null; onAccess: (access: Access) => void }) {
  const [agents, setAgents] = useState<Agents | null>(null);
  const [looking, setLooking] = useState(true);
  const calls = useAsked(api.assistants.calls);
  const look = useCallback(async () => {
    setLooking(true);
    setAgents(await api.assistants.all().catch(() => ({ can: false, agents: [] })));
    setLooking(false);
  }, []);
  useEffect(() => void look(), [look]);
  const here = isHere(location.hostname);
  const url = agents?.url ?? `${location.origin}/mcp`;
  const program = agents?.program ?? PROGRAM;
  const client = calls.value?.client;
  return (
    <div className="flex flex-col gap-5">
      <Card icon={Bot} title={t("mcp_assistants")}>
        <p className="mb-4 max-w-3xl text-(--muted)">{t("mcp_intro")}</p>
        {!here && (
          <div className="mb-4">
            <Notice>{t("mcp_elsewhere")}</Notice>
          </div>
        )}
        <div className="max-w-xl">
          <CopyBlock label={t("mcp_address")} text={url} />
        </div>
        {client && (
          <p className={`mt-2 ${NOTE}`}>{t("mcp_last", { name: [client.name, client.version].filter(Boolean).join(" "), time: when(client.at) })}</p>
        )}
        <div className="mt-5 grid gap-3 lg:grid-cols-3">
          {AGENTS.map(({ id, name }) => (
            <AgentCard
              key={id}
              id={id}
              name={name}
              url={url}
              looking={looking && !agents}
              agent={agents?.agents.find((a) => a.agent === id)}
              onChanged={(next) => setAgents((all) => all && { ...all, agents: all.agents.map((a) => (a.agent === next.agent ? next : a)) })}
            />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className={`max-w-3xl min-w-0 flex-1 basis-60 ${NOTE}`}>
            {t("mcp_after")} {t("mcp_updates")}
          </p>
          {agents?.can && (
            <Button look="quiet" icon={<RefreshCw size={16} />} busy={looking} onClick={() => void look()}>
              {t("health_again")}
            </Button>
          )}
        </div>
      </Card>

      <Card icon={MessageCircle} title={t("mcp_try")}>
        <div className="grid gap-2 lg:grid-cols-3">
          {(["mcp_try_status", "mcp_try_install", "mcp_try_saves"] as const).map((key) => (
            <CopyBlock key={key} words text={t(key)} />
          ))}
        </div>
      </Card>

      <Card icon={ShieldCheck} title={t("mcp_safety")}>
        <div className="max-w-3xl space-y-3">
          <p>{t("mcp_safety_body")}</p>
          <p className="text-(--muted)">
            {t("mcp_ask_body")} {t("mcp_keys")}
          </p>
          {access && <AccessSwitch access={access} onAccess={onAccess} />}
          <p className={NOTE}>{t("mcp_change_limit")}</p>
        </div>
      </Card>

      <Card icon={SquareTerminal} title={t("mcp_others")}>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <CopyBlock label={t("mcp_gemini")} text={geminiCommand(url)} />
          <CopyBlock label={t("mcp_any")} text={byHand(url)} />
          <CopyBlock label={t("mcp_cursor")} text={cursorSettings(url)} />
          <div className="min-w-0">
            <CopyBlock label={t("mcp_desktop")} text={desktopSettings(program, url.replace(/\/mcp$/, ""))} />
            {program === PROGRAM && <p className={`mt-1 ${NOTE}`}>{t("mcp_desktop_path", { path: PROGRAM })}</p>}
          </div>
        </div>
        <p className="mt-4">
          <a className="text-(--accent) underline" href={GUIDE} target="_blank" rel="noreferrer">
            {t("mcp_guide")}
          </a>
        </p>
      </Card>
    </div>
  );
}

const STATE: Record<State, [Key, Tone]> = {
  missing: ["mcp_state_missing", "idle"],
  unclear: ["mcp_state_unclear", "warn"],
  not_added: ["mcp_state_not_added", "idle"],
  added: ["mcp_state_added", "good"],
  moved: ["mcp_state_moved", "warn"],
};

/** One assistant: whether it has PS3Upload, a button for that, and the same by hand. Nothing in its settings changes
 *  before somebody presses. */
function AgentCard({
  id,
  name,
  url,
  looking,
  agent,
  onChanged,
}: {
  id: AgentId;
  name: string;
  url: string;
  looking: boolean;
  /** Missing when the page is open on another computer. */
  agent: Agent | undefined;
  onChanged: (next: Agent) => void;
}) {
  const { busy, error, run } = useAction();
  const state = agent && stateOf(agent, url);
  const change = (adds: boolean) => () => run(async () => onChanged(await (adds ? api.assistants.add(id) : api.assistants.remove(id))));
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-(--radius-card) border border-(--line) p-4">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{name}</h3>
        {looking && <Badge tone="idle">{t("checking")}</Badge>}
        {state && <Badge tone={STATE[state][1]}>{t(STATE[state][0])}</Badge>}
      </div>
      {state === "moved" && <p className={NOTE}>{t("mcp_moved_body")}</p>}
      {state && state !== "missing" && state !== "added" && (
        <Button look="primary" icon={state === "moved" ? <RefreshCw size={16} /> : <Plus size={16} />} busy={busy} onClick={change(true)}>
          {state === "moved" ? t("mcp_update") : t("mcp_add", { name })}
        </Button>
      )}
      {state === "added" && agent?.can_remove && (
        <Button icon={<Trash2 size={16} />} busy={busy} onClick={change(false)}>
          {t("mcp_remove")}
        </Button>
      )}
      {state === "added" && !agent?.can_remove && <p className={NOTE}>{t("mcp_opencode_remove")}</p>}
      <ActionError text={error} />
      <div className="mt-auto space-y-2">
        <CopyBlock label={t("mcp_by_hand")} text={addCommand(id, url, agent?.found ? agent.global : undefined)} />
        <CopyBlock label={t("mcp_check")} text={checkCommand(id)} />
      </div>
    </section>
  );
}

function AccessSwitch({ access, onAccess }: { access: Access; onAccess: (access: Access) => void }) {
  const { busy, error, run } = useAction();
  return (
    <div>
      <fieldset disabled={access.locked || busy}>
        <Check label={t("mcp_change")} checked={!access.read_only} onChange={(on) => void run(async () => onAccess(await api.assistants.allow(on)))} />
      </fieldset>
      <p className={NOTE}>{t(access.locked ? "mcp_change_locked" : "mcp_change_hint")}</p>
      <ActionError text={error} />
    </div>
  );
}

// ---- tools ----

function Tools({ looks }: { looks: boolean }) {
  const { value: all, problem, again } = useAsked(async () => tools(await api.assistants.tools()));
  const [words, setWords] = useState("");
  const [limit, setLimit] = useState<Limit>("all");
  if (problem) return <Trouble problem={problem} again={again} />;
  if (!all) return <Waiting />;
  const found = all.filter((x) => matches(words, x.name, x.title, x.about));
  const of = (one: Limit) => found.filter((x) => one === "all" || x.does === one);
  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-3xl text-(--muted)">
        {t("mcp_tools_about")} {looks && t("mcp_looks_note")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <SearchField label={t("mcp_tools_search")} value={words} onChange={setWords} />
        <Limits limit={limit} onLimit={setLimit} count={(one) => of(one).length} />
      </div>
      {of(limit).length === 0 && <p role="status">{t("search_none", { words })}</p>}
      {byScreen(of(limit)).map(([screen, some]) => (
        <ToolGroup key={screen} screen={screen} tools={some} />
      ))}
    </div>
  );
}

const Waiting = () => (
  <div className="grid gap-3">
    <Skeletons count={5} className="h-20" />
  </div>
);

function ToolGroup({ screen, tools }: { screen: string; tools: Tool[] }) {
  const known = Object.hasOwn(SCREENS, screen) ? SCREENS[screen as Screen] : SCREENS.mcp;
  return (
    <section>
      <h2 className="mb-2 flex items-center gap-2 px-1 font-semibold">
        <known.icon size={16} aria-hidden className="shrink-0 text-(--accent)" />
        {t(known.label)}
      </h2>
      <ul className="card divide-y divide-(--line)">
        {tools.map((x) => (
          <li key={x.name} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 dir="ltr" className="font-mono text-[0.8125rem] font-semibold [overflow-wrap:anywhere]">
                {x.name}
              </h3>
              <DoesBadge does={x.does} />
            </div>
            <p dir="ltr" lang="en" className="mt-1 max-w-4xl text-start text-(--muted) [overflow-wrap:anywhere]">
              <English text={x.about} />
            </p>
            {x.takes.length > 0 && (
              <Fold title={t("mcp_takes")}>
                <Takes takes={x.takes} />
              </Fold>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- the API ----

function Api({ console }: { console: Console | undefined }) {
  const { value: all, problem, again } = useAsked(async () => routes(await api.assistants.api()));
  const [words, setWords] = useState("");
  const [limit, setLimit] = useState<Limit>("all");
  const origin = location.origin;
  const found = (all ?? []).filter((r) => matches(words, r.method, r.path, r.about));
  const of = (one: Limit) => found.filter((r) => one === "all" || r.does === one);
  return (
    <div className="flex flex-col gap-5">
      <Card icon={Webhook} title={t("api_title")}>
        <p className="mb-4 max-w-3xl text-(--muted)">{t("api_about")}</p>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <CopyBlock label={t("api_address")} text={`${origin}/api`} />
          <CopyBlock label={t("api_document")} text={`curl -s ${origin}/api/openapi.json -o ps3upload-openapi.json`} />
        </div>
        <ul className="mt-4 max-w-3xl list-disc space-y-1 ps-5 text-(--muted)">
          {(["api_know_errors", "api_know_transfers", "api_know_versions", "api_know_others"] as const).map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      </Card>
      {problem && <Trouble problem={problem} again={again} />}
      {!all && !problem && <Waiting />}
      {all && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SearchField label={t("api_search")} value={words} onChange={setWords} />
            <Limits limit={limit} onLimit={setLimit} count={(one) => of(one).length} />
          </div>
          {of(limit).length === 0 ? (
            <p role="status">{t("search_none", { words })}</p>
          ) : (
            <ul className="card divide-y divide-(--line)">
              {of(limit).map((r) => (
                <RouteRow key={`${r.method} ${r.path}`} route={r} origin={origin} console={console?.id ?? null} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function RouteRow({ route, origin, console }: { route: Route; origin: string; console: string | null }) {
  const [answer, setAnswer] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const params = [...route.query, ...route.body];
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 dir="ltr" className="min-w-0 font-mono text-[0.8125rem] font-semibold [overflow-wrap:anywhere]">
          <span className="text-(--accent)">{route.method}</span> {route.path}
        </h3>
        <DoesBadge does={route.does} />
        {route.closed && <Badge tone="idle">{t("api_person")}</Badge>}
      </div>
      <p dir="ltr" lang="en" className="mt-1 max-w-4xl text-start text-(--muted)">
        <English text={route.about} />
      </p>
      <Fold title={t("api_more")}>
        <div className="space-y-3">
          {params.length > 0 && <Takes takes={params} />}
          <p dir="ltr" lang="en" className="text-start text-xs text-(--muted) [overflow-wrap:anywhere]">
            <span className="font-semibold text-(--text)">{t("api_answer")}</span> {route.answer}
          </p>
          <CopyBlock text={curl(route, origin, console)} />
          {canTry(route, console) && (
            <Button icon={<Play size={16} />} busy={busy} onClick={() => run(async () => setAnswer(await tryOut(addressOf(route, console))))}>
              {t("run_go")}
            </Button>
          )}
          <ActionError text={error} />
          {answer !== null && (
            <pre dir="ltr" tabIndex={0} role="status" className="max-h-72 overflow-auto rounded-(--radius-field) bg-(--color-surface-3) p-3 text-start font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {answer}
            </pre>
          )}
        </div>
      </Fold>
    </li>
  );
}

/** What came, as it is; an error of the engine is an answer too. */
async function tryOut(address: string): Promise<string> {
  const response = await fetch(address).catch(() => {
    throw new Error(t("engine_gone"));
  });
  const text = await response.text();
  try {
    return `${response.status}\n${JSON.stringify(JSON.parse(text), null, 2)}`;
  } catch {
    return `${response.status}\n${text}`;
  }
}

// ---- what they did ----

const RESULT: Record<string, [Key, Tone]> = {
  done: ["st_done", "good"],
  failed: ["mcp_did_failed", "bad"],
  refused: ["mcp_did_refused", "warn"],
  asked: ["mcp_did_asked", "idle"],
};

const when = (at: number) => new Date(at).toLocaleString(document.documentElement.lang || undefined, { dateStyle: "short", timeStyle: "short" });

function Recent() {
  const { value, problem, again } = useAsked(api.assistants.calls);
  useEffect(() => {
    const timer = setInterval(again, 3000);
    return () => clearInterval(timer);
  }, [again]);
  if (problem && !value) return <Trouble problem={problem} again={again} />;
  if (!value) return <Waiting />;
  const { calls, client } = value satisfies Calls;
  if (calls.length === 0) return <Empty icon={History} title={t("mcp_did_none")} body={t("mcp_did_none_body")} />;
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-3xl text-(--muted)">
        {t("mcp_did_about")} {client && t("mcp_last", { name: [client.name, client.version].filter(Boolean).join(" "), time: when(client.at) })}
      </p>
      <ul className="card divide-y divide-(--line)">
        {calls.map((c, i) => (
          <li key={calls.length - i} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 dir="ltr" className="font-mono text-[0.8125rem] font-semibold [overflow-wrap:anywhere]">
                {c.tool}
              </h3>
              <Badge tone={RESULT[c.result]![1]}>{t(RESULT[c.result]![0])}</Badge>
              <time dateTime={new Date(c.at).toISOString()} className={`ms-auto tabular-nums ${NOTE}`}>
                {when(c.at)}
              </time>
            </div>
            {c.target && (
              <p dir="ltr" className="mt-1 text-start font-mono text-xs text-(--muted) [overflow-wrap:anywhere]">
                {c.target}
              </p>
            )}
            {c.why && (
              <p dir="ltr" lang="en" className="mt-1 text-start text-xs text-(--muted) [overflow-wrap:anywhere]">
                {c.why}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
