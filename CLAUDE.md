# PS3Upload: working notes for agents

PS3 sibling of PS4Upload and PS5Upload (`../ps4upload`, `../ps5upload`), and much smaller. Like them:
a loader waits on the PS3 (TCP 9021), PS3Upload sends its helper there, and works with the helper
(TCP 9140). webMAN MOD's FTP and web commands still work as a second way in, but the owner does not
want PS3Upload to rely on them.

- `engine/`: Rust workspace. `ps3upload-core` (FTP and web client, path rules, discovery),
  `ps3upload-engine` (transfer queue, HTTP API on 127.0.0.1:**19510**, serves the page),
  `ps3upload-fake` (a pretend PS3 for tests and `make demo`).
- `client/`: React + Vite + Tailwind; `src-tauri/` is the desktop shell, with the engine inside it.
  It is its own Cargo workspace. All words are in `client/src/strings.ts` (English),
  and in `client/src/locales/*.json` in 20 more languages: a new or changed text goes into all of them (`language.test.ts`).
  `said_...` texts are the engine's own messages, word for word: change both (`said.ts`, `said.test.ts`).
- The look is PS4Upload's and PS5Upload's, as close as possible (owner, 2026-12-24): `index.css` takes their tokens and
  panels as they are, `nav.ts` their screens' names, icons and order. Logos: `scripts/brand-assets.py`.
- `ps3/`: our programs for the PS3 (SDK: `scripts/install-ps3-sdk.sh`; `make -C ps3` builds all into
  `ps3/dist`, and the engine takes the helper from there when it is built). `setup` is the app that
  starts the `loader`; `helper` serves files, status, messages and power, in the FTP that
  `ps3upload-core/src/ftp.rs` speaks. `play` (9142) is the controller, sent when it is wanted. The helper also adds up, copies and measures on the PS3 (`XSUM`, `XCOPY`, `XSIZE`: `copy.rs`, `common/sum.h`). `make -C ps3 test` runs the real source of both on this
  computer. Read `docs/LOADERS.md` first.
- Never connect to 9021 to look for a PS3: other consoles' loaders take any connection as something
  to run. The loader says who it is on 9141.
- Remote Play: `ps3upload-core/src/premo.rs`, `ps3upload-engine/src/play.rs`, `client/src/stream.ts`; the picture made larger:
  `picture.ts` (WebGL 2), the menu put together from thirds: `menu.ts`; the large pictures of
  Remote Play (MPEG-4, 720x480) are decoded by `mpeg4.ts` in a worker, the ATRAC3 sound of some games by `play/atrac3.ts`, and `film.ts` draws one more between every two.
  What plays belongs to the window, not to the Play screen: `play/session.ts` (connection, picture, sound), shown by `play/Stage.tsx`
  or on other screens by `play/Mini.tsx`; settings in `play/Drawer.tsx`. Never
  write to the PS3's settings (`xRegistry`, pairing: `scripts/pair_ps3.py --pair`) without the owner at the PS3.
  `tests/pretend_play.py`: the real engine, helper and plugin against Emutron's (`../emutron`, before `../console-testbed`) pretend Remote Play, 50 s.
- What plays (keys, controllers, fingers, mouse) is in `client/src/play/`: `input.ts` makes the seven bytes of all of them, `settings.ts` keeps
  what the player chose, `ControlsSettings.tsx` shows it; `pauseInput(owner, on)` while a sheet is open over the game.
  `padTable.ts` is made by `scripts/gen-pad-mappings.mjs`. `tests/controls.cjs`: the real page in Chrome with made-up controllers and
  fingers, 20 s. Run it after changing any of these or `Controller.tsx`.
- Same systems as the siblings (owner, 2026-12-24): Windows, macOS, Linux (x64 and ARM), Android, iPhone, Docker.
  Phones run the whole engine (`client/src-tauri/src/lib.rs`, `scripts/release/android*`); who may use an engine
  on a server: `access.rs`. `gh workflow run publish.yml` builds all and publishes nothing; only a tag releases.
- First test on a real PS3, with its owner: `scripts/first_test.py --all` (guided, about 20 minutes, asks before anything that
  matters); `--care`: the fan and the clock only. `tests/pretend_first_test.py` rehearses it on this computer, 1 minute: run it after changing the script.
- `tests/pages.cjs` (slow, refused and missing answers on every screen), `tests/stage.cjs` (the picture, its settings, the small window,
  clips) and `tests/controls.cjs`: the real page in Chrome, the first two also in Safari's engine; 15 s each. Run them after changing the page.
- A phone as the controller: `phone.rs` (a second server, only while somebody wants it, with the pad's page and nothing else), `PadApp.tsx`, `play/phones.ts`; `tests/phone.cjs`.
- `tests/layout.py`: every screen in 5 sizes and 5 languages, tells what is cut off. Run it after changing a screen's layout; 1 minute.
- Pages tell what happened through `client/src/notices.ts` (messages and the bell). Dropped files: `drop.tsx`; the desktop
  shell hands it their paths.
- Phones start the engine with a key (`start_private`, `access.rs`): every request needs its cookie, also Android's service.
- Starting and closing games, disc images: `ps3/helper/source/games.h` and `ps3/common/disc.h` (`XGAME`, `XDISC`), `games.rs`, `discs.rs`,
  `ps3upload-core/src/iso.rs`; in the app `library.ts` (games and discs as one list), `starter.tsx`, `GamePage.tsx`. A game is asked
  nothing in its first 8 seconds. Starting a disc image from the app works on the real PS3 (2026-12-30); a game of the Game menu was not tried.
  Minecraft works there (2026-12-28), but start it only when the owner says so; its terms are theirs to accept.
- Updates of games: `updates.rs` asks Sony's server, only when somebody presses the button, and checks its certificate against
  Sony's root. Archives and links: `unpack.rs`, `http.rs`. Backups of saves by themselves: `autosave.rs`. Tidying up: `games.rs`, `Storage.tsx`. Health: `Health.tsx`.
- AI assistants and the API: `docs/MCP.md`. A new address in `api::router` also goes into `mcp/routes.rs` (a test compares them),
  and what the app can do gets a tool in `mcp/tools.rs`. The page: `client/src/mcp.ts`, `screens/Mcp.tsx`.
- Fan and clock: `ps3/common/fan.h` (who should have it, tested by `ps3/test/fan_sim.c`), `ps3/helper/source/helper_*.h`, `care.rs`,
  `Care.tsx`; read "Fan and clock" in `docs/LOADERS.md` first. Never set a fan speed that stays.
- Newer (2026-12-31, tried with the pretend PS3 only): the queue's order, speed limit and staying awake (`jobs.rs` `turn`, `pace.rs`), off when
  all is sent (`off.rs`), play time (`played.rs`), messages to a phone (`alerts.rs`: its addresses are secrets, never in a log or an answer),
  why a game does not start (`doctor.rs`), find and speed (`survey.rs`), trophies (`trophies.rs`), at a time of day (`clocked.rs`): trophies, the
  check, find and speed worked on the real PS3 (2026-12-31), plugins used before (`plugins.rs`).
- Menu bar and tray: the page asks the engine (`window.rs`), the desktop shell does it (`client/src-tauri/src/tray.rs`), `client/src/tray.tsx`.
- Controls of one game alone and macros: `play/settings.ts` (`setGame`, `ownControls`), `play/macros.ts`. Names of drives and folders: `places.ts`.
- One card per game with its updates and data: `libraryCards` in `library.ts`. Choosing files here: `LocalPicker.tsx`.
- Game folders: `ps3upload-core/src/disc.rs`, `engine/.../builds.rs`, `docs/GAME_FOLDERS.md`.
- Thanks (`screens/Thanks.tsx`, `thanks/`, the website's `#thanks`): the picture is shared with PS4Upload, the names come from PS5Upload only:
  `node scripts/supporters.mjs` before a release. Names by the alphabet, never amounts or an order.
- Closing a game: `games.rs` `Busy` (held until the menu is all back), `play.rs` `end_for_a_close`; read "A game closed during a Remote Play
  session" in `docs/LOADERS.md` before changing either.
- `scripts/auto.py`: `check` runs every test side by side (say what failed from `output/auto/`), `mac` builds and installs the Mac app
  while it is closed, `ps3` tries the real PS3 with nobody there (own files only, no game, no restart; refuses while it is busy or
  warm, and when this build has newer PS3 programs, unless somebody near the PS3 says `--renew`). Speeds: `output/ps3-history.jsonl`.
- After changing `ps3/`, raise the `VERSION` in that program: only a newer one replaces what runs.
- `tests/pretend_ps3.py`: the real engine against Emutron's pretend PS3 (another project's, made
  from webMAN's source on its own). Run it after changing transfers; about 45 s.
- `tests/pretend_menu.py`: the real engine, helper and play plugin against Emutron's PS3 menu (states and times as
  measured, disc images, power cuts, drives pulled out; what froze the real PS3 fails). 20 s. Run it after changing `ps3/`,
  `copy.rs`, `transfer.rs`, `games.rs` or `discs.rs`; new measurements from the real PS3 go to that project's session.
- `docs/WEBMAN.md`: how webMAN really behaves. Read it before changing `ftp.rs` or `transfer.rs`.
  New findings go there, and into the fake PS3 when they matter for safety.
- `docs/LESSONS.md`: what the siblings learned the hard way, what is done here and what is left, and
  the rules for tests on the real PS3.

- The repository is set up like PS4Upload's and PS5Upload's (owner, 2026-12-24): issue forms, triage
  (`scripts/issue-evidence.mjs`), labels, ruleset, `PR gate`. The version is in `VERSION`;
  `scripts/update-version.py` copies it. Notes for users go into `CHANGELOG.md`, Unreleased.
- Website: `site/` (no build step; English only), `scripts/site-*`, `pages.yml`. `scripts/site-shots.py` takes its
  pictures again after the app's look changed. It and the README say what was tried on a real PS3: keep both true.
- Updates of the app: `client/src-tauri/src/update.rs` through the engine's `/api/update` (`update.rs`): the page has no
  rights in the app. GitHub first, else SourceForge (`newest.rs`, `RELEASING.md`): file names and `latest.json` stay as they are. Tried on a Mac with a debug build and `PS3UPLOAD_UPDATE_FROM`; not on Windows or Linux yet.
- Releases: `RELEASING.md` (`release-tag.yml`, `scripts/release/`).

## Rules

- `make check` before a commit. Commits by phantomptr, "For #N" and never Fixes/Closes.
- webMAN's folder delete is recursive and runs with full rights: every path that changes something
  goes through `paths::check_change` or `paths::check_remove`.
- Never read or log console IDs (IDPS, PSID; webMAN's `@info17` to `@info19`).
- The API has no password, so it stays on 127.0.0.1 unless its owner names other addresses (`access.rs`), and
  answers its own page only (`api::guard`).
- Plain user language; do not name or compare other tools (webMAN MOD is a requirement, so it is
  named). Say what was not tested on a PS3.
- The owner's PS3 is in `~/cairn/fleet/devices.md`; ask before restarting or turning it off.
