# PS3Upload: working notes for agents

PS3 sibling of PS4Upload and PS5Upload (`../ps4upload`, `../ps5upload`), but much smaller: there is
no helper of our own on the console. Being replaced: it talks to webMAN MOD (FTP 21, web
commands 80), and the owner wants our own loader and helper instead (`ps3/`, docs/LOADERS.md).

- `engine/`: Rust workspace. `ps3upload-core` (FTP and web client, path rules, discovery),
  `ps3upload-engine` (transfer queue, HTTP API on 127.0.0.1:**19510**, serves the page),
  `ps3upload-fake` (a pretend PS3 for tests and `make demo`).
- `client/`: React + Vite + Tailwind; `src-tauri/` is the desktop shell, with the engine inside it.
  It is its own Cargo workspace. All words are in `client/src/strings.ts`.
- `ps3/`: our programs for the PS3 (SDK: `scripts/install-ps3-sdk.sh`; `make -C ps3/setup`). `loader` takes
  plugins on TCP 9021, `setup` is the app that starts it. `python3 ps3/loader/test/test.py` runs the
  loader's real source on this computer. Read `docs/LOADERS.md` first.
- `tests/pretend_ps3.py`: the real engine against console-testbed's pretend PS3 (another project's, made
  from webMAN's source on its own). Run it after changing transfers; about 45 s.
- `docs/WEBMAN.md`: how webMAN really behaves. Read it before changing `ftp.rs` or `transfer.rs`.
  New findings go there, and into the fake PS3 when they matter for safety.
- `docs/LESSONS.md`: what the siblings learned the hard way, what is done here and what is left, and
  the rules for tests on the real PS3.

## Rules

- `make check` before a commit. Commits by phantomptr, "For #N" and never Fixes/Closes.
- webMAN's folder delete is recursive and runs with full rights: every path that changes something
  goes through `paths::check_change` or `paths::check_remove`.
- Never read or log console IDs (IDPS, PSID; webMAN's `@info17` to `@info19`).
- The API has no password, so it stays on 127.0.0.1 and answers its own page only (`api::guard`).
- Plain user language; do not name or compare other tools (webMAN MOD is a requirement, so it is
  named). Say what was not tested on a PS3.
- The owner's PS3 is in `~/cairn/fleet/devices.md`; ask before restarting or turning it off.
