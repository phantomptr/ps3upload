/** What the MCP & API screen shows, without the screen: commands for each assistant, the tools, the addresses. */

export type AgentId = "claude-code" | "codex" | "opencode";

/** An assistant of this computer (engine: agents.rs). */
export interface Agent {
  agent: AgentId;
  found: boolean;
  added: boolean;
  /** `null` though it was added: it starts the bridge instead. */
  url: string | null;
  can_remove: boolean;
  unclear: boolean;
  /** Its command by hand needs `--global` (OpenCode 2). */
  global: boolean;
}

export interface Agents {
  /** The page is open on the engine's own computer. */
  can: boolean;
  url?: string;
  /** The program that Claude Desktop can start. */
  program?: string | null;
  agents: Agent[];
}

/** Whether assistants may change something (engine: mcp/rights.rs). */
export interface Access {
  read_only: boolean;
  setting: boolean;
  locked: boolean;
}

export type Does = "reads" | "changes" | "loses";

/** Something an assistant did. */
export interface Call {
  at: number;
  tool: string;
  title: string;
  target: string | null;
  does: Does;
  result: "done" | "failed" | "refused" | "asked";
  why: string | null;
}

export interface Calls {
  client: { name: string; version: string | null; at: number } | null;
  calls: Call[];
}

export const AGENTS: { id: AgentId; name: string }[] = [
  { id: "claude-code", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "opencode", name: "OpenCode" },
];

/** `moved`: it has another address than this engine's. */
export type State = "missing" | "unclear" | "not_added" | "added" | "moved";

export function stateOf(agent: Agent, url: string): State {
  if (!agent.found) return "missing";
  if (agent.unclear) return "unclear";
  if (!agent.added) return "not_added";
  return agent.url === null || agent.url.replace(/\/+$/, "") === url ? "added" : "moved";
}

/** The address as a terminal takes it. */
const plain = (url: string) => (/^[\w:/.[\]-]+$/.test(url) && !url.includes("[") ? url : `"${url}"`);

/** `global`: OpenCode 2 adds to the folder it runs in without that word; version 1 does not know it. */
export function addCommand(agent: AgentId, url: string, global = agent === "opencode"): string {
  if (agent === "claude-code") return `claude mcp add --scope user --transport http ps3upload ${plain(url)}`;
  return `${agent} mcp add ps3upload --url ${plain(url)}${global ? " --global" : ""}`;
}

export const checkCommand = (agent: AgentId) => `${agent === "claude-code" ? "claude" : agent} mcp list`;

export const geminiCommand = (url: string) => `gemini mcp add --scope user --transport http ps3upload ${plain(url)}`;

const settings = (server: object) => JSON.stringify({ mcpServers: { ps3upload: server } }, null, 2);

export const cursorSettings = (url: string) => settings({ url });

/** Stands for the program's path where the page cannot know it. */
export const PROGRAM = "/path/to/PS3Upload";

/** Claude Desktop does not reach an address of this computer: it starts PS3Upload as a bridge. */
export function desktopSettings(program: string, origin: string): string {
  const usual = origin === "http://127.0.0.1:19510";
  return settings({ command: program, args: usual ? ["mcp"] : ["mcp", "--url", origin] });
}

export const byHand = (url: string) =>
  `curl -s ${plain(url)} -H "content-type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

// ---- tools ----

export interface Take {
  name: string;
  needed: boolean;
  about: string;
}

export interface Tool {
  name: string;
  title: string;
  about: string;
  does: Does;
  /** The screen of the app for the same things. */
  screen: string;
  takes: Take[];
}

interface RawTool {
  name: string;
  title: string;
  description: string;
  inputSchema: { properties: Record<string, { description?: string }>; required: string[] };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  _meta: { "ps3upload/screen": string };
}

export function tools(answer: { result?: { tools?: RawTool[] } }): Tool[] {
  return (answer.result?.tools ?? []).map((t) => ({
    name: t.name,
    title: t.title,
    about: t.description,
    does: t.annotations.readOnlyHint ? "reads" : t.annotations.destructiveHint ? "loses" : "changes",
    screen: t._meta["ps3upload/screen"],
    takes: Object.entries(t.inputSchema.properties).map(([name, p]) => ({
      name,
      needed: t.inputSchema.required.includes(name),
      about: p.description ?? "",
    })),
  }));
}

/** Whether every word is somewhere in these. */
export function matches(words: string, ...texts: string[]): boolean {
  const all = texts.join(" ").toLowerCase();
  return words.toLowerCase().split(/\s+/).every((w) => all.includes(w));
}

/** By screen, in the order they came. */
export function byScreen(all: Tool[]): [string, Tool[]][] {
  const groups = new Map<string, Tool[]>();
  for (const tool of all) groups.set(tool.screen, [...(groups.get(tool.screen) ?? []), tool]);
  return [...groups];
}

// ---- the API ----

interface Schema {
  type?: string;
  enum?: (string | number)[];
  minimum?: number;
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
}

export interface Param extends Take {
  /** Something of the right kind, for an example. */
  example: string | number | boolean | string[] | object;
}

export interface Route {
  method: string;
  path: string;
  about: string;
  answer: string;
  does: Does;
  /** Why assistants do not get to it. */
  closed: string | null;
  query: Param[];
  body: Param[];
}

interface Operation {
  summary: string;
  parameters: { name: string; in: string; required: boolean; description: string; schema: Schema }[];
  requestBody?: { content: { "application/json": { schema: Schema } } };
  responses: Record<string, { description: string }>;
  "x-ps3upload": { does: Does; closed_to_assistants?: string };
}

/** Real values where the usual one says something. */
const EXAMPLES: Record<string, string> = {
  path: "/dev_hdd0/packages",
  host: "192.168.1.50",
  title: "BLES01234",
  message: "Hello",
  user: "00000001",
};

function example(name: string, schema: Schema): Param["example"] {
  if (schema.enum) return schema.enum[0]!;
  if (schema.type === "integer") return schema.minimum ?? 0;
  if (schema.type === "boolean") return true;
  if (schema.type === "array") return ["..."];
  if (schema.type === "object") return {};
  return EXAMPLES[name] ?? "...";
}

export function routes(document: { paths?: Record<string, Record<string, Operation>> }): Route[] {
  return Object.entries(document.paths ?? {}).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => {
      const schema = op.requestBody?.content["application/json"].schema;
      return {
        method: method.toUpperCase(),
        path,
        about: op.summary,
        answer: op.responses["200"]?.description ?? "",
        does: op["x-ps3upload"].does,
        closed: op["x-ps3upload"].closed_to_assistants ?? null,
        query: op.parameters
          .filter((p) => p.in === "query")
          .map((p) => ({ name: p.name, needed: p.required, about: p.description, example: example(p.name, p.schema) })),
        body: Object.entries(schema?.properties ?? {}).map(([name, s]) => ({
          name,
          needed: !!schema?.required?.includes(name),
          about: s.description ?? "",
          example: example(name, s),
        })),
      };
    }),
  );
}

/** The address with this PS3's id in it, and what the query needs. */
export function addressOf(route: Route, console: string | null): string {
  const path = console && route.path.startsWith("/api/consoles/") ? route.path.replace("{id}", encodeURIComponent(console)) : route.path;
  const query = route.query.filter((q) => q.needed).map((q) => `${q.name}=${encodeURIComponent(String(q.example))}`);
  return query.length ? `${path}?${query.join("&")}` : path;
}

/** Inside '...' of a terminal. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export function curl(route: Route, origin: string, console: string | null): string {
  const method = route.method === "GET" ? "" : ` -X ${route.method}`;
  const needed = route.body.filter((b) => b.needed);
  // Without a needed one: the first, to show how.
  const shown = needed.length ? needed : route.body.slice(0, 1);
  const body = Object.fromEntries(shown.map((b) => [b.name, b.example]));
  const data = route.body.length ? ` -H 'content-type: application/json' -d ${quoted(JSON.stringify(body))}` : "";
  return `curl -s${method} "${origin}${addressOf(route, console)}"${data}`;
}

/** It can be tried with one press: it only looks, and everything it needs is known. */
export function canTry(route: Route, console: string | null): boolean {
  const known = !addressOf(route, console).includes("{");
  return route.method === "GET" && route.does === "reads" && !route.closed && known && !route.query.some((q) => q.needed);
}

export function isHere(host: string): boolean {
  return host === "localhost" || host === "[::1]" || /^127(\.\d+){3}$/.test(host);
}
