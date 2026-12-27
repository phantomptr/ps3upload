import { expect, test } from "vitest";
import {
  addCommand,
  addressOf,
  type Agent,
  byHand,
  byScreen,
  canTry,
  checkCommand,
  curl,
  cursorSettings,
  desktopSettings,
  isHere,
  matches,
  routes,
  stateOf,
  tools,
} from "./mcp";

const URL = "http://127.0.0.1:19510/mcp";
const agent = (over: Partial<Agent>): Agent => ({ agent: "codex", found: true, added: false, url: null, can_remove: true, unclear: false, global: false, ...over });

test("tells how an assistant stands", () => {
  expect(stateOf(agent({ found: false }), URL)).toBe("missing");
  expect(stateOf(agent({ unclear: true }), URL)).toBe("unclear");
  expect(stateOf(agent({}), URL)).toBe("not_added");
  expect(stateOf(agent({ added: true, url: `${URL}/` }), URL)).toBe("added");
  // It starts the bridge, which finds the engine by itself.
  expect(stateOf(agent({ added: true }), URL)).toBe("added");
  expect(stateOf(agent({ added: true, url: "http://127.0.0.1:50000/mcp" }), URL)).toBe("moved");
});

test("commands and settings to copy", () => {
  expect(addCommand("claude-code", URL)).toBe(`claude mcp add --scope user --transport http ps3upload ${URL}`);
  expect(addCommand("codex", URL)).toBe(`codex mcp add ps3upload --url ${URL}`);
  expect(addCommand("opencode", URL)).toBe(`opencode mcp add ps3upload --url ${URL} --global`);
  expect(addCommand("opencode", URL, false)).toBe(`opencode mcp add ps3upload --url ${URL}`);
  expect(addCommand("opencode", "http://[::1]:19510/mcp")).toContain('"http://[::1]:19510/mcp"');
  expect(checkCommand("claude-code")).toBe("claude mcp list");
  expect(byHand(URL)).toContain('"method":"tools/list"');
  expect(JSON.parse(cursorSettings(URL))).toEqual({ mcpServers: { ps3upload: { url: URL } } });
  const args = (origin: string) => JSON.parse(desktopSettings("C:\\PS3Upload.exe", origin)).mcpServers.ps3upload;
  expect(args("http://127.0.0.1:19510")).toEqual({ command: "C:\\PS3Upload.exe", args: ["mcp"] });
  expect(args("http://127.0.0.1:50000").args).toEqual(["mcp", "--url", "http://127.0.0.1:50000"]);
});

test("reads the tools as the engine lists them", () => {
  const one = (name: string, reads: boolean, loses: boolean, screen: string) => ({
    name,
    title: name,
    description: "About it",
    inputSchema: { properties: { path: { description: "Where" }, more: {} }, required: ["path"] },
    annotations: { readOnlyHint: reads, destructiveHint: loses },
    _meta: { "ps3upload/screen": screen },
  });
  const all = tools({ result: { tools: [one("a", true, false, "files"), one("b", false, false, "games"), one("c", false, true, "files")] } });
  expect(all.map((x) => x.does)).toEqual(["reads", "changes", "loses"]);
  expect(all[0]!.takes).toEqual([
    { name: "path", needed: true, about: "Where" },
    { name: "more", needed: false, about: "" },
  ]);
  expect(byScreen(all).map(([screen, some]) => [screen, some.map((x) => x.name)])).toEqual([
    ["files", ["a", "c"]],
    ["games", ["b"]],
  ]);
  expect(tools({})).toEqual([]);
});

test("a search wants every word, wherever it is", () => {
  expect(matches("PS3 delete", "files_delete", "from the PS3")).toBe(true);
  expect(matches("delete game", "files_delete")).toBe(false);
  expect(matches("", "anything")).toBe(true);
});

test("addresses, with an example that can be run", () => {
  const answers = { "200": { description: "A list" } };
  const id = { name: "id", in: "path", required: true, description: "", schema: { type: "string" } };
  const path = { name: "path", in: "query", required: true, description: "The folder", schema: { type: "string" } };
  const body = { content: { "application/json": { schema: { properties: { action: { enum: ["restart", "shutdown"] }, why: { type: "string" } }, required: ["action"] } } } };
  const all = routes({
    paths: {
      "/api/consoles/{id}/status": { get: { summary: "How it is", parameters: [id], responses: answers, "x-ps3upload": { does: "reads" } } },
      "/api/consoles/{id}/size": { get: { summary: "How large", parameters: [id, path], responses: answers, "x-ps3upload": { does: "reads" } } },
      "/api/consoles/{id}/power": { post: { summary: "Power", parameters: [id], requestBody: body, responses: answers, "x-ps3upload": { does: "loses" } } },
      "/api/mcp/calls": { get: { summary: "Calls", parameters: [], responses: answers, "x-ps3upload": { does: "reads", closed_to_assistants: "Yours" } } },
    },
  });
  const [status, size, power, calls] = all as [(typeof all)[0], (typeof all)[0], (typeof all)[0], (typeof all)[0]];
  const origin = "http://127.0.0.1:19510";
  expect(curl(status, origin, "18f")).toBe(`curl -s "${origin}/api/consoles/18f/status"`);
  expect(addressOf(status, null)).toBe("/api/consoles/{id}/status");
  expect(addressOf(size, "18f")).toBe("/api/consoles/18f/size?path=%2Fdev_hdd0%2Fpackages");
  expect(curl(power, origin, "18f")).toBe(`curl -s -X POST "${origin}/api/consoles/18f/power" -H 'content-type: application/json' -d '{"action":"restart"}'`);
  expect(power.body).toMatchObject([{ name: "action", needed: true }, { name: "why", needed: false }]);
  expect([canTry(status, "18f"), canTry(status, null), canTry(size, "18f"), canTry(power, "18f"), canTry(calls, "18f")]).toEqual([true, false, false, false, false]);
  expect(calls.closed).toBe("Yours");
});

test("knows the engine's own computer", () => {
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) expect(isHere(host)).toBe(true);
  for (const host of ["nas.local", "192.168.1.5", "127.evil.com"]) expect(isHere(host)).toBe(false);
});
