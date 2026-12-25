# Lessons taken from the sibling projects

Asked on 2026-12-24: PS4Upload, PS5Upload, NS2Upload, AVA1 and Console-TestBed.

## Done here

| Lesson | Where |
|---|---|
| Look at the console again on every resume; finished files may be gone | `transfer.rs`, `order` |
| Start a file over when its source changed (size **or** time), never join two halves | `send_file` |
| After a break, a new temporary name for every try | `pick_up` |
| After a break compare much more than the last 1 MiB: FTP cannot say what reached the drive | `TAIL_BROKEN` |
| A lost answer to the rename does not say whether it happened: look | `Part::complete` |
| Treat a lost connection as normal; give up after a time without progress, at once only if the PS3 never answered | `PATIENCE`, `FIRST_TRIES` |
| A refused install must not send the package again | test `a_refused_install_does_not_send_again` |
| One missed answer does not make a console "off" | `Overview.tsx` |
| Send nothing to a console that was told to restart or turn off | `Consoles::leave_alone` |
| Ask before replacing files | `SendDialog.tsx` |
| Two engines must not share their files; a state file that cannot be read is kept aside | `store.rs` |
| "a" and "A" are one file on FAT32; no file over 4 GB | `preflight` |
| Kill and restart at random moments: finds more than planned tests | test `survives_being_closed_at_any_moment` |
| Loopback only, `Host` and `Origin` checked, also for `/mcp` | `api::guard` |
| A bug report without addresses, passwords and keys | `report.rs`, `log.rs` |
| Assistants get the same API with the same rules | `mcp.rs` |

## For later

- **Measure on the PS3 before tuning.** Many small files: round trips decide. Try one listing per
  folder instead of `SIZE` per file. Use fixed sets (2000 small files, one big one), several runs.
- Check an install by its result (`/dev_hdd0/game/<title>` and its size), not only by the answer.
- A new folder could be sent under a temporary name and renamed once, so a half game never has its
  real name.
- The app says when there is a newer release (`update.ts`); it does not install it by itself. That needs a signing key
  that the owner makes and keeps, from the first release on.
- **A helper of our own with AVA1**: only if webMAN is too slow or fragile. First measure BLAKE3 +
  ChaCha20-Poly1305 in plain C on the PS3; then run AVA1's vectors on a big-endian machine. Nobody
  has built it for one.

## Testing on the real PS3

- Read the address and MAC on the PS3's own network screen first.
- Work only in `/dev_hdd0/tmp/ps3upload-test`; in `packages` one clearly named file.
- Order: status and lists, small upload and read back, pause and resume, break the connection on
  the computer's side (never by the PS3's power), one homebrew package the owner agreed to,
  restart last with somebody beside it.

## From the first evening on a real PS3 (2026-12-24, Evilnat 4.93, Cobra 8.5, D-PEX)

- The app, the loader, the helper, replacing the helper over the network, and putting a newer loader into the app: work.
- `netAccept` fails when the other side has cut the connection already. That is no broken port: `ps3/common/accept.h`.
- About 2 MB/s, with one connection or three: the network was the limit, not the helper.
