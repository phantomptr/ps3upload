# Lessons taken from the sibling projects

Asked on 2026-12-24: PS4Upload, PS5Upload, NS2Upload, AVA1 and Console-TestBed.

## Done here

| Lesson | Where |
|---|---|
| Look at the console again on every resume; finished files may be gone | `transfer.rs`, `order` |
| Start a file over when its source changed (size **or** time), never join two halves | `send_file` |
| After a break, a new temporary name for every try | `pick_up` |
| After a break compare much more than the last 1 MiB: FTP cannot say what reached the drive. Our helper (0.0.8) adds up its own drive, so 512 MiB are compared in seconds, and a wrong piece costs only what comes after it | `right_up_to` |
| A wrong byte in the middle of a file of the right size stayed there unnoticed: the answer to `STOR` has the sum of what was written | `send_bytes`, `ps3/common/sum.h` |
| Delete an original only after its copy was read back and compared | `copy.rs` |
| After a pause or a break a copy with the right size can still be wrong (drive pulled out, two transfers with the same goal): a move compares all of it again, and stops when the original changed | `copy.rs`, `test_a_move_that_was_paused_loses_nothing` |
| A file that arrived may not be on the drive yet when the power goes, and keeps the right size: after a break the last 512 MiB of finished files are compared, a save that is put back is flushed first | `first_doubtful`, `tests/pretend_menu.py` |
| What may be tidied up depends on everybody who sends: the helper refuses to delete what another device writes, and a save that was moved aside for a restore counts as needed | `is_in_use` in the helper, `Queue::needs` |
| What is known of a running game belongs to its process: another game may have started since | `is_settled` in `games.h` |
| A folder the PS3 could not read to its end must not count as all of it: `MLSD` answers `226 part` | `Listing::whole` |
| A lost answer to the rename does not say whether it happened: look | `Part::complete` |
| Treat a lost connection as normal; give up after a time without progress, at once only if the PS3 never answered | `PATIENCE`, `FIRST_TRIES` |
| A PS3's clock may say 2005: what is newest is the order things came here, not the PS3's date | `new_state` in `autosave.rs` |
| "How long ago" never comes from a clock that somebody may set | `ps3/common/steady.h` |
| A refused install must not send the package again | test `a_refused_install_does_not_send_again` |
| One missed answer does not make a console "off" | `Overview.tsx` |
| Send nothing to a console that was told to restart or turn off | `Consoles::leave_alone` |
| Ask before replacing files | `SendDialog.tsx` |
| Two engines must not share their files; a state file that cannot be read is kept aside | `store.rs` |
| "a" and "A" are one file on FAT32; no file over 4 GB | `preflight` |
| Kill and restart at random moments: finds more than planned tests | test `survives_being_closed_at_any_moment` |
| Loopback only, `Host` and `Origin` checked, also for `/mcp` | `api::guard` |
| A bug report without addresses, passwords and keys | `report.rs`, `log.rs` |
| Assistants get the same API with the same rules, can be held to only looking, and never get the PS3's settings and keys | `mcp/` |
| The list of the API's addresses must not go stale: a test compares it with the router | `mcp/routes.rs` |
| An assistant's app may answer a question by itself, at once: that is nobody's yes | `mcp/ask.rs` |

## For later

- **Measure on the PS3 before tuning.** Many small files: round trips decide. Try one listing per
  folder instead of `SIZE` per file. Use fixed sets (2000 small files, one big one), several runs.
- Check an install by its result (`/dev_hdd0/game/<title>` and its size), not only by the answer.
- A new folder could be sent under a temporary name and renamed once, so a half game never has its
  real name.
- **A helper of our own with AVA1**: only if webMAN is too slow or fragile. First measure BLAKE3 +
  ChaCha20-Poly1305 in plain C on the PS3; then run AVA1's vectors on a big-endian machine. Nobody
  has built it for one.

## Testing on the real PS3

- `python3 scripts/first_test.py --all` leads through everything that needs somebody at the PS3, and was rehearsed first
  (`tests/pretend_first_test.py`): time at the real PS3 is not for finding mistakes in the test.
- Read the address and MAC on the PS3's own network screen first.
- Work only in `/dev_hdd0/tmp/ps3upload-test`; in `packages` one clearly named file.
- Order: status and lists, small upload and read back, pause and resume, break the connection on
  the computer's side (never by the PS3's power), one homebrew package the owner agreed to,
  restart last with somebody beside it.

## From the first evening on a real PS3 (2026-12-24, Evilnat 4.93, Cobra 8.5, D-PEX)

- The app, the loader, the helper, replacing the helper over the network, and putting a newer loader into the app: work.
- `netAccept` fails when the other side has cut the connection already. That is no broken port: `ps3/common/accept.h`.
- About 2 MB/s, with one connection or three: the network was the limit, not the helper.
- Installing PS3Upload.pkg again over the network works: its files, the entry in Package Manager, "Install completed",
  and the entry goes away by itself.
- **The XMB froze when PS3Upload was opened from the menu while the menu's picture was running** (play 0.0.9). Ping and the
  ports still took connections, nothing answered. The cause, measured on 2026-12-25: the video memory is taken from the
  menu 0.3 s before its running mode says so, and we asked for the mode only. One bad read in any plugin stops the whole
  XMB. Since then `common/menu.h` is asked before every read and 10 times in a line, and explore_plugin goes 1.1 s before the
  memory does. Tried there: six starts of an app with the picture running, two of them with some 50 connections made and
  cut on the way: no freeze. Not tried: a real game, a film, a disc.
- A loader that serves is never stopped by the app; the helper swaps a newer one in a quiet menu (`XLOADER`): works.
- Installing PS3Upload.pkg again with its new icon and PIC1.PNG: works; the new pictures were there at once.
- From a second review, also changed: the helper stays loaded while the menu may still call it back or reads the path of a
  package; one change of plugins at a time; memory is left for a game; a loader's file is forced onto the drive.

## From the work on the picture (2026-12-26)

- Try it on what a real PS3 sent before anything is tuned: made-up waves led to filters that spoiled real letters. Record
  first (the page's own messages), then compare off the console.
- An engine that is killed leaves Remote Play open on the PS3. Its waiting screen looks like another TV mode (720x480).
- Measured against full pictures: the network (Anime4K, x2 twice) beats FSR 1 and the browser in the menu by 2 to 3 dB,
  below 2 ms for a picture on an M1 Max. A device that needs more than 28 ms gets less to do.

- What a device offers is not all it can do: the PS3 names 480x272 as its largest picture, and its own program has a larger one,
  uncut, for who asks for it. When a picture is cut off, look at what came from the PS3 before looking at our page.

## From the first look at the phone apps (2026-12-26, iPhone, iPad and Android in a simulator and an emulator)

- Tell `VideoDecoder` the size of the picture: Android takes 1280 x 720 when it is not told, and a picture of 480 x 272 then
  sits in the corner of that (`avcConfig`).
- An iPhone puts a cross of its own over an element in full screen, right where L1 and L2 are: there the page fills its
  window itself.
- `position: relative` and `fixed` on one element: the browser takes one of them, and it was the wrong one. Seen only where
  there is no full screen of the browser.
- A phone closes an app in the middle of Remote Play. The PS3 then lets nobody in: the engine keeps what it needs to end
  that session (`remote-play.json`).
- In a debug build the page is read from the computer's drive, which a phone does not have:
  `CARGO_PROFILE_DEV_DEBUG_ASSERTIONS=false npx tauri android build --debug --apk --target aarch64`.
- `tauri ios build` wants the simulator of exactly Xcode's version. Without it: build the library with cargo for
  `aarch64-apple-ios-sim`, copy it to `gen/apple/Externals/arm64/debug/libapp.a`, take the `preBuildScripts` out of a copy
  of `project.yml`, then xcodegen and xcodebuild.
