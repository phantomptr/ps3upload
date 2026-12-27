# AI assistants and scripts (MCP and the API)

PS3Upload's engine has an [MCP](https://modelcontextprotocol.io) server inside, so an AI assistant can work with your
PS3. There is nothing more to install: it is there while PS3Upload is open. Scripts use the same engine through its API.

```
http://127.0.0.1:19510/mcp
http://127.0.0.1:19510/api
```

**So far this was tried with a pretend PS3 only, not with an assistant on a real one.** The phone app has neither: there
PS3Upload answers to its own screen only.

## Set it up

In the app: **MCP & API**. It adds PS3Upload to Claude Code, Codex and OpenCode with one press, and has the lines to copy
for others, with the right address in them. By hand:

| Assistant | What to do |
|---|---|
| Claude Code | `claude mcp add --scope user --transport http ps3upload http://127.0.0.1:19510/mcp` |
| Codex | `codex mcp add ps3upload --url http://127.0.0.1:19510/mcp` |
| OpenCode | `opencode mcp add ps3upload --url http://127.0.0.1:19510/mcp --global`; version 1 without `--global` |
| Gemini CLI | `gemini mcp add --scope user --transport http ps3upload http://127.0.0.1:19510/mcp` |
| Cursor | `{ "mcpServers": { "ps3upload": { "url": "http://127.0.0.1:19510/mcp" } } }` in `~/.cursor/mcp.json` |
| Claude Desktop | `{ "mcpServers": { "ps3upload": { "command": "<program>", "args": ["mcp"] } } }` under Settings → Developer → Edit Config |

`<program>` is PS3Upload itself; the app shows its path. Started with `mcp` it opens no window: it passes the
assistant's messages on to the PS3Upload that is open. `ps3upload-engine mcp` does the same, and `--url` names another
address. After adding it, start a new conversation in the assistant.

## What it can do

The tools do what the app does: find PS3s, look at files, games, disc images, saves, photos and temperatures, send
and install, start and close games, back saves up and put them back, get updates, tidy up, show a message, set the fan,
restart. `transfers_wait` and the `..._status` tools wait for long work. **MCP & API › Tools** lists all of them.

For the rest there are `api_catalog`, `api_describe` and `api_request`, which reach the engine's API. There are also
prompts to begin with (install a package, free up space, find a problem, back up saves, update games) and three
resources: `ps3upload://catalog`, `ps3upload://openapi` and `ps3upload://consoles/{id}/status`.

What ends with `_here` is on the computer the engine runs on. Every other path is on the PS3.

## What it may do

- **There is no password.** The engine answers this computer only, unless `PS3UPLOAD_ALLOW_IP` lets others in, and no
  web page of somebody else. Never open it to the internet.
- **Let your assistant's app ask you.** Every tool says whether it only looks, changes something, or can lose something
  (`destructiveHint`). Keep the last kind on "ask".
- **PS3Upload asks as well** when the app can show a question (MCP 2026-07-28 with `elicitation`): before deleting,
  moving to another drive, closing a game, restarting, putting a save back, replacing a game, running a plugin, taking a
  PS3 off the list, and calls of the API that change something. A yes is good for that one call. When nobody can be
  there to answer, `PS3UPLOAD_MCP_ASK=0` in the engine's environment turns the questions off.
- **Only looking**: turn off **Assistants can change things** in the app. It counts at once. `PS3UPLOAD_MCP_READ_ONLY=1`
  in the engine's environment does the same, and the app cannot turn it back on then.
- An assistant cannot reach that switch, the pairing for Remote Play, or passwords, and does not get the PS3's settings,
  licences and console IDs copied. The rules for paths are those of the app: what the PS3 needs to start is not changed.
- **MCP & API › Recent** shows what assistants did since PS3Upload was opened.

All of this is about PS3Upload's tools. A program that can run commands on your computer can reach the engine without
them.

## The API

`GET /api/openapi.json` describes every address: what it takes, what it answers, and whether it changes something.
**MCP & API › API** shows the same, with a line to copy for each.

```sh
curl -s http://127.0.0.1:19510/api/consoles
curl -s "http://127.0.0.1:19510/api/consoles/<id>/games"
curl -s -X POST http://127.0.0.1:19510/api/consoles/<id>/notify -H 'content-type: application/json' -d '{"message":"Hello"}'
```

- `<id>` comes from `/api/consoles`.
- When something does not work, the answer has an `error` that says why.
- Sending and installing answer at once with a transfer. Ask `/api/transfers` until its `status` is `done`, `failed` or
  `cancelled`.
- Addresses can change with a new version.

## For who works on it

`engine/crates/ps3upload-engine/src/mcp/`: `tools.rs` has the tools, `routes.rs` every address of the API (a test compares
it with `api::router`), `ask.rs` the questions, `rights.rs` the switch and the list of calls. `agents.rs` adds PS3Upload
to assistants, `bridge.rs` is `mcp`. The page is `client/src/mcp.ts` and `screens/Mcp.tsx`.
