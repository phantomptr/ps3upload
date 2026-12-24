# What webMAN MOD does

Read from webMAN MOD's source (1.47.50h, commit d61ff32, 2026-12-21; files named below), not from
a console. The stand-in PS3 (`engine/crates/ps3upload-fake`) copies these habits. Check them on a
real PS3 before relying on anything marked **not checked**.

## FTP (`include/ftp.h`, port 21)

| What | Detail | What PS3Upload does |
|---|---|---|
| `PASV` | Sends 227, then waits for the data connection before reading another command. Clears `REST`. | Always PASV, connect, REST, STOR/RETR |
| Commands | One `recv` is one command; one without `\r\n` ends the session | One write per command, no pipelining |
| Upload ends early, connection closed cleanly | Keeps the file, answers `226 OK` | Compares the size after every file |
| Upload's connection breaks | Deletes the file by its path once the receive fails or times out (20 s, 60 s for the first session, or the user's own setting), so possibly after the app is back | Uploads under a temporary name and changes that name after a break |
| `REST n` + `STOR` | Opens for appending, whatever `n` is | `n` is always the file's size, and the end of the file is compared first |
| `RMD` | Deletes the folder and everything in it | `paths.rs` guards every path |
| `RNTO` onto an existing file | Plain `cellFsRename`; result **not checked** | Deletes the old file first, once the new one is complete |
| Transfers | Two at once; a third waits 15 s, then `421` | One transfer at a time per console |
| `MLSD <missing folder>` | Lists the current folder instead | `CWD` first |
| Root listing | A drive's `size` is its free space | Used for free space |
| End of a listing | `226 [path] [free CPU: 52C / RSX: 55C]` | Temperatures when the web commands are off |
| Login | Any name; password only if one is set in webMAN | |
| Paths | 263-byte buffers. `$USERID$`-style tags are replaced. `"<\|>:*?` are dropped from USB paths | Refused by `paths.rs` |
| "Unlock savedata" setting | Changes PARAM.SFO while it is written, so a read-back differs | |

## Web commands (`include/cmd/*.h`, port 80)

GET only, one 2048-byte `recv`. `+` is a space; `;/` starts a second command.

- `/popup.ps3=<text>` answers the text itself with `@infoN` filled in, and shows nothing on the TV
  (`cmd/edit_chat_popup.h`, `cpursx.h`): 9 temperatures and fan, 11 time since start, 13 total
  running time, 15 game, 20 firmware, 24 webMAN version. 17-19 are console IDs: never read them.
- `/install_ps3<path>` starts an install and keeps the package; `/install.ps3` deletes it after.
  400 with "install from XMB" when a game runs. 200 only means that it started.
- `/shutdown.ps3`, `/restart.ps3`, `/popup.ps3?<message>`.
