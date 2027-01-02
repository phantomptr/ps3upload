# Running our own programs on a PS3

> **Decision (owner, 2026-12-24): PS3Upload does not rely on webMAN.** Way E below is what we build:
> `ps3/loader` (a plugin that waits on TCP 9021), `ps3/setup` (an app in the Game column that starts
> it, without touching what runs at boot) and `ps3/payload-hello` (the first thing to send). Next:
> trying all of it on a real PS3. webMAN support stays as an option.
> Others do the same with the same SDK: ps3-gippad (a VSH plugin proven on a real 4.93), PSL1GHT's own
> plugin template (tested on CFW 4.93), and ps3-pkg-manager, which hands packages to the PS3's own
> installer by writing an install task instead of using webMAN.

Research of 2026-12-24, read from source code: webMAN MOD d61ff32, Cobra 8.5 608ac4a (4.93 PEX),
PS3LoadPlugin 1775bda, PS3LoadX bac7dde, PSL1GHT a443fc5. **Nothing here was run on a PS3 yet.**

## The kinds of program

| Kind | Runs | Like on PS4/PS5 |
|---|---|---|
| SELF / EBOOT.BIN | In front, one at a time; the XMB waits behind it | An app or game |
| SPRX (VSH plugin) | In the background inside the XMB, also during games. Slots 1-6, webMAN takes one | A payload that stays (our helpers) |
| Kernel payload | In the kernel, through Cobra (`RUN_PAYLOAD`) or `boot_plugins_kernel.txt` (5) | kstuff-like. A mistake can stop the PS3 from starting. Not needed |

There is no program that runs beside a game as a process of its own, as `elfldr` starts them.

## Ways to load

| Way | Needs | Verdict |
|---|---|---|
| **A. FTP + webMAN commands** | webMAN with PKG Launcher (its installer brings it), the "app_home/PS3_GAME" icon | **First.** Nothing of ours on the PS3 |
| B. PS3LoadPlugin, TCP 4299 | A plugin; needs webMAN too, and uses way A inside | Works with the `ps3load` tool. Version 0.5; its fixes of 2026-12-10 are not in the release. Building it needs Sony's SDK |
| C. PS3LoadX, TCP 4299 | An app that must be open | Fallback. Starts the SELF itself, so no PKG Launcher |
| D. Package | Nothing | For finished apps: install once, then start it (`/play.ps3<TITLEID>`) |
| **E. Our own plugin** | Built with PSL1GHT (`templates/vsh-plugin`) | **Second.** The real "elfldr" |
| F. webMAN `/loadprx.ps3<file>.sprx` | webMAN, not the lite edition | How E gets started and tried without a restart |
| G. Sony's Target Manager (DEX) | Sony's own SDK | Not for us: we cannot ship or ask for it |

### Way A, step by step

What PS3LoadPlugin does from inside, done from the computer:

1. Upload to `/dev_hdd0/tmp/ps3upload/<name>.self` (the ending matters).
2. `/xmb.ps3$exit` if something runs, then wait until webMAN reports the XMB.
3. `/mount.ps3/unmount`, then `/app_home.ps3`.
4. `/mount.ps3/dev_hdd0/tmp/ps3upload/<name>.self`

webMAN writes the path into `/dev_hdd0/game/PKGLAUNCH/USRDIR/launch.txt` and starts PKG Launcher,
which starts the SELF (`mount_misc.h`, `pkglaunch/main.c`).

- Check first, over FTP: `/dev_hdd0/game/PKGLAUNCH` exists and `category_game.xml` contains
  `seg_gamedebug`. Without the second webMAN does nothing and says nothing.
- Sign with PSL1GHT's `make_self`. PKG Launcher's notes promise "retail" SELFs only.
- No arguments get through. PS3LoadPlugin waits 5 s and tries again while the XMB is still shown.

### Way E: what our plugin would do

Listen on one port, take a file in pieces, check it, start it, and answer whether it started, which
none of the others does. Speak the `ps3load` format too (`HAXX`, version, argument length, size,
uncompressed size, zlib data, big-endian), so existing tools work. Later: forward the program's
messages, or faster file transfer.

From PSL1GHT's `PRX.md`, all learned on real consoles:
- Sign it (`make_sprx`) and pad it (`--pad`). A fake-signed one shut a PS3 down.
- No newlib; use the XMB's own library. `module_start` must return at once; work in a thread.
- Load it by hand first (F). In `boot_plugins.txt` it starts at every boot, so a crash there comes
  back every time.
- Whoever reaches the port runs code on the PS3: accept only computers the owner allowed.

## If a plugin stops the PS3 from starting

- **Custom firmware**: start in the PS3's recovery menu (safe mode). Evilnat's Cobra 8.5 then renames
  `boot_plugins.txt` to `.bak` by itself (`modulespatch.c`), and `stage2.bin` too: Cobra stays off until the
  toolbox turns it on again, and our app beeps three times until then.
- **PS3HEN**: hold R2 while HEN gets enabled; it then starts no plugins (`ps3hen/payload`). Its installer renames the
  list to `.hen` for a while: leave the list alone then.
- A USB stick with its own `boot_plugins.txt` is **not** a sure way out. Cobra looks for
  `/dev_usb000/boot_plugins.txt` first, but it does so when the internal drive is mounted, and
  nothing makes sure that the stick is mounted by then (`storage_ext.c`). Not tried.

## webMAN that comes with the firmware

Cobra 8.5 first tries `/dev_flash/vsh/module/webftp_server.sprx`, before `boot_plugins.txt`. Its
comment speaks of a switch that turns this on; where the switch is was not found. It is not running
on the owner's PS3. A flash copy brings no PKG Launcher, so way A needs the installer anyway.

## Who this is for (owner, 2026-12-24: every jailbroken PS3)

| PS3 | Jailbreak | Plugin calls (system call 8) | State |
|---|---|---|---|
| Fat, Slim up to 25xx | CFW with Cobra (CEX, DEX, PEX, D-PEX) | Cobra's own | Same source for all four; the owner has D-PEX 4.93 |
| Slim 30xx, Super Slim, and all others | PS3HEN 4.80 to 4.93 | The same numbers (`ps3hen/payload/main.c`), same `boot_plugins.txt` | Needs a tester |
| Older CFW without Cobra | | None: our loader cannot be started | Not supported; say so clearly |

Open for HEN: ps3-gippad's notes say that a plugin that was unloaded keeps its slot there, so a new
helper may need a restart of the PS3. Our loader then answers "does not stop". PSL1GHT's start-up code
now reports the stop itself, which may cure it. Try it before promising anything.

`ps3/setup` beeps three times on a PS3 without these calls, and shows the reason and what to do on the TV
(**not tried on a PS3**; it is also in `/dev_hdd0/tmp/ps3upload/setup.txt`).

## Installing packages without webMAN

Built (`install.rs`, `pkg.rs`), tested against our helper's source, **not on a PS3**:
- **Games, updates, homebrew** are decrypted and unpacked on the computer while they are sent. A new one is
  collected in `/dev_hdd0/tmp/ps3upload/install/<content ID>` and moved to `/dev_hdd0/game/<title>` at once.
- The XMB lists only what its own installer has seen, so an install task with a tiny package (PARAM.SFO and
  the icon) goes to `/dev_hdd0/vsh/game_pkg/8000000x`. The person installs that once on the PS3.
- **Themes and the rest** go whole into such a task.

To find out on the PS3: does the XMB show a new task without a restart? Can our plugin start the waiting
install by itself (webMAN does, through `game_ext_plugin`)? Then nothing is left to do on the PS3.

## Starting with the PS3

The app's switch (helper command `XBOOT`, `ps3/common/boot.h`) adds one line for our loader to
`/dev_hdd0/boot_plugins.txt`; other lines stay, the old file is kept as `.old`.

Guard: the loader puts `/dev_hdd0/tmp/ps3upload/starting` when it starts before the menu is there, and takes it away after two minutes
when the XMB is there too (its `explore_plugin`). When the next start finds it, the loader takes its own line
out and ends at once, without running anything else; the next time the app is opened, it says so on the TV. When
the list cannot be written (a full drive), all of it is renamed to `.old`: then no plugin starts with the PS3.

What the guard does not see: a freeze before the loader's first line of code, and an XMB that freezes later than
two minutes after the start. Then the recovery menu helps (above). A PS3 turned off within those two minutes
looks the same as a crash and also turns the switch off.

`boot_plugins_kernel.txt` is never written, by the helper or the engine: Cobra runs what it names inside the kernel.

## Controller and Remote Play

Built, tested on the computer from the page to the plugin's own source, **not on a PS3**:

- **Controller**: `ps3/play`, a plugin on TCP 9142 that the helper starts when somebody presses Play. It makes
  a controller of its own, as webMAN MOD does, and removes it when the computer goes away.
- **Picture and sound**: the engine's `premo.rs` speaks the PS3's own Remote Play (TCP 9293), the page decodes
  H.264 and AAC itself (WebCodecs). Written from PsOldRemotePlay's notes. That project has no licence: use
  its facts, do not copy its code.
- **Who the PS3 lets in**: only a paired device. The plugin reads the paired ones from
  `/dev_flash2/etc/xRegistry.sys` (`PAIRED`); PS3Upload then plays in the place of that device. Nothing else
  of that file leaves the PS3 (it has accounts in it), and the engine keeps and logs none of it.

- **The menu's picture without any pairing** (`SCREEN`, play plugin 0.0.3): the plugin reads the picture out of the
  video memory, as webMAN MOD does for its screenshots: the memory is at 0xC0000000 for the XMB, the place of the
  shown picture at 0x60201104, its size from `paf`. Every third point of every other line of a 1080p picture, the even and
  the odd lines in turn, as a JPEG of about 15 KB. Since play 0.0.19 another third with every pair (`SCREEN` says which), so
  that the page has all points of a menu that stands still after 18 pictures (`client/src/menu.ts`): seen on a PS3
  (2026-12-26), its smallest letters are as on the TV, also with the waves behind them, at 7.6 pictures a second. Only reads,
  only in the menu; in a game it says so. While Remote Play waits on the PS3, its screen is 720x480. **On a PS3 (2026-12-24, 1080p): right and clean, 11 pictures a second.** The place at 0x60201104 changes
  with every picture of the XMB, and the old one is wiped at once: ask for it before and after every line. Measured
  there: a read takes 0.6 microseconds for 4 bytes and 0.9 for 8, wherever it is, and 2 to 4 threads together are not
  faster; a whole 640x360 takes 143 ms to read and 17 ms to make a JPEG of. So only fewer points make it faster, or
  the graphics chip copying the picture into main memory by itself. Not tried in other video modes.

**Pairing this computer without such a device**: the Play page has a **Pair this computer** action,
backed by the engine's `GET /consoles/<id>/remote-play/pairing` and
`POST /consoles/<id>/remote-play/pair` endpoints. `scripts/pair_ps3.py` does the same from a terminal.
**Only with the owner at the PS3**, because pairing writes to its settings and restarts it. The PS3
keeps eight places for devices in `xRegistry.sys`. The plugin (`PAIR`) checks the whole file, copies
it to `/dev_hdd0/tmp/ps3upload/xRegistry.<n>.sys`, compares the copy with the file byte for byte (the menu may have
written a setting in that moment: then nothing is changed), and writes a locally generated address, id and key, and the
name "PS3Upload", into the first free place. An empty place on a real PS3 can have zero-length fields, so the plugin
grows those fields in the value table. It reads all of it again: the device must be there and every other value
as it was, or the saved original is written back over it (the file is never emptied first). The engine sends `XPOWER restart` at once.
`UNPAIR` takes it away again.
- PS4Upload and PS5Upload use Sony's Remote Play registration protocols, where the console can
  produce a pairing code over the network. A PS3 does not have that service: its Remote Play
  credentials live in `xRegistry.sys`. PS3Upload's engine therefore generates fresh device
  credentials and the console plugin writes them on the PS3. The engine keeps no copy of them on the
  computer. After the restart, the owner opens PS3Upload on the PS3 again if it does not start with
  the PS3, then opens **Network > Remote Play** before choosing **Remote Play** in the app.
- Others did this by hand on a PS3 with custom firmware, and then had picture, sound and controls
  (https://github.com/jamiejones85/ps3-remote-play, 2026-12). They wrote the whole file, with a name for the device, and `keyType` 0; ours writes the same values. The read path, including the real console's zero-length empty fields,
  was tested on the owner's CECH-2501A; the plugin writes were tested on this computer against its real
  C source and the engine. **Seen on that PS3 (2026-12-25)**: paired, restarted by itself, still
  paired after; Remote Play then connected in half a second, 480x272, 30 pictures a second with sound, and a button
  shows in the picture after about 0.1 s. Without a new session every 19 s its picture was damaged after about 30 s;
  the change takes up to 0.8 s. A connection to port 9293 that hangs up at once ends Remote Play there with error
  80010235: never only look whether that port is open. Games: see below.
- **The large picture** (2026-12-27, that PS3): asked with `PREMO-Video-Codec-Ability: M4HD,...` and
  `PREMO-Video-Resolution: 720x480` (`WISHES` in `premo.rs`), it sends MPEG-4 part 2 (packets of kind 0xFA) with that size, 30 a
  second, a whole one every second, up to 2.5 Mbit/s (the menu takes about 1), and **all of the TV's picture**. It does not
  offer that by itself. No browser plays this kind: `client/src/mpeg4.ts` decodes it, in a worker (`mpeg4.worker.ts`), 2 ms a
  picture on an M1 Max. Up to 864x480 is allowed, but 720x480 is what the PS3 draws: anything else is less sharp (0.8 to 3 dB, measured on pictures of the menu). Minecraft got the same size; other games may give H.264 or
  a smaller size, which play too. While somebody plays, the TV's own picture in the video memory only says "Remote Play
  in Progress"; the menu is drawn in the same place for a seventh of the time, so it cannot be read from there.
- **What limits the picture** (2026-12-27, recordings from that PS3): its size. The PS3 packs the menu almost without loss (quantiser 2 or 3 of
  31 for nine blocks in ten) and sends 1.0 to 1.4 of the 2.5 Mbit/s it may, so neither Wi-Fi nor the packing costs anything to speak of. Against true 1080p
  pictures made as small as the PS3's: the network of `picture.ts` wins 0.5 to 4.4 dB over plain enlarging. Larger ones of the same kind win 0.3 to 0.5 dB
  on words, lose as much on photos and take six times as long; one of the same size, taught on made-up menus, won nothing.
  A game was not measured.
- 120 pictures a second: a Mac's web view stops at 60 on its own; `src-tauri/src/smooth.rs` takes that away (measured in the app: 60, then 120).
  M1 Max, full screen, Smart, a recording: 113 a second.
- The damage after 20 to 45 s: of the whole pictures, the only encrypted ones, single bytes are wrong from then on (measured:
  from 24, 26, 29 and 38 s on, in nearly every one). The page says so when it cannot decode one (`again`), and the engine starts
  another session, or before that in a quiet moment (`time_for_another`). Its price, measured: good-bye 20 ms, search 25 ms, the
  new session 450 ms, its first picture 250 ms. There is no way around: a second video in the same session is refused (80029802), a
  session beside the old one too (80029840), and a video that is closed ends its session.
- What the PS3 says about its small pictures (2026-12-26, that PS3): sizes 320x240, 432x240, 480x272; 128 to 1024 kbit/s, 512 to begin with; 30 pictures a second at most. `best_rate` asks for 1024 (`Mode:
  change-bitrate`, signed with a mark of its own; the first request is often dropped): up to a quarter more for each
  picture of the menu. These are the middle 90 % of the TV's picture, in both directions.
- PS3Upload opens **Network > Remote Play** itself (plugin: `REMOTE open|close|ask`): it tells the menu's
  explore_plugin to go to `seg_premo` and open it, only in a quiet menu, and closes it with Circle when it was the one
  that opened it. Seen on that PS3: open in 1.4 s, closed in 1.5 s, a picture 5 s after the press on **Remote
  Play** (13 s right after a close: the menu needs its time). Just opened, the PS3 refuses with 80029841 until it
  hears searches; the engine tries again.
- `SLOTS` only looks. `free` includes the zero-length fields real consoles use for unused places.
  `missing` means the PS3 has not created the entries at all; PS3Upload will not invent those because
  the registry also holds accounts and network settings. Pair a PSP or PS Vita once in
  **Settings > Remote Play Settings > Register Device**, then return to the Play page.
- The app asks for explicit confirmation before pairing because the PS3 will restart at once.
- Way back when the PS3 does not start: recovery menu, Restore Default Settings (games and saves stay).

The PS3's own menu (Register Device) can also pair a phone or PC, over a Wi-Fi network the PS3 makes. How its
messages are locked is not fully known, so that way is closed for now.

What others measured on a real PS3, built into `premo.rs` and `play.rs`: no session without a search just before
it; the good-bye must be signed; the first requests for picture and sound are often dropped; some PS3s damage the
picture 20 to 45 s into every session, so a new one starts every 19 s; a game's start ends the session.
- **Smooth** (2026-12-30, that PS3, on Wi-Fi: a round trip takes 37 to 44 ms, to the router only 5). In the menu only the first
  whole picture of a session has the decoder's settings; the ones in `PREMO-Video-Config` are of another size there. Put before
  the later ones (from 2026-12-28 on) they stopped the picture after one second. Now they are only used where the PS3 sends none.
  Whole pictures come once a second, 20 to 80 KB. With 128 KB on their way at once some got lost, and it stood still for 0.3 to
  2.5 s; with 40 KB that is rare. A new session needs its search first (refused 8 of 8 without) and takes 0.75 s; asking for
  things side by side does not make it shorter. In the menu, in Chrome: 59 pictures a second drawn, a tap is seen after
  80 to 100 ms. Not measured in a game, nor with a cable.
- **A game** (2026-12-28, that PS3, Minecraft BLES01976 from its disc image, started with Cross inside Remote Play): the PS3 hangs up,
  refuses connections, and is back after about 9 s with `PREMO-Exec-Mode: GAME`, still M4HD 720x480 and M4A. Closed: back in the menu
  after about 14 s. A new connection to a game that runs works too. Its detailed pictures have 80 KB: the length in a packet's
  head has two bytes and begins at 0 again after 65535 (`true_length`), and before that was known such pictures were cut off.

- **A game that does not allow it** (2026-12-30, that PS3): the same Minecraft with 0x85 taken out of `ATTRIBUTE` in its image (0x20020) still comes,
  as `GAME M4V 480x272 AT3`: MPEG-4 of kind 0xFB, and ATRAC3 of kind 0xFC, 384 bytes a packet, 1920 ticks apart, so 48 kHz. Our decoders took
  1217 pictures and 1222 packets of it without a fault, the sound as FFmpeg does. A PARAM.SFO of our own in
  `/dev_hdd0/game/BLES01976` (`GD`, `ATTRIBUTE` 0x40000 or 0x40085) changed nothing either way, also after the game was started once: not built.
  The disc's own file determines the requested mode in the two games tested.
- **LittleBigPlanet 3** (BCUS98362 v1.26, 2026-12-31): the disc image on that PS3 gave GAME M4V 480x272 AT3, with audio but
  no video packets. A separate copy with only ATTRIBUTE changed from 0x820700 to 0x820785 gave GAME M4HD 720x480 M4A.
  Three sessions ended after about 10 s each with 459, 468 and 459 audio packets and zero video packets. Changing the flags
  did not restore video. The PS3 reported the game running. No TV picture was available for verification.
  Even after ending Remote Play, closing that game at 03:19:56 ET lost the connection about 15 s later. The helper
  was started again and the console reported the menu. The reason is unknown. Avoid repeated launch and close attempts.
- **Minecraft** (BLES01976 v1.84, 2026-12-31): one connection with 452 audio packets and no picture during startup,
  then the next had video. Allow a normal startup before reporting a missing picture. On the English 720x480 stream,
  the disabled-network notice was dismissed with one Circle press. The next screen was the terms, left untouched.
  The detector checks two parts of the heading and the overlay lines on the device. No frame is saved by the detector.
- **Start and play here** (2026-12-30, that PS3): Remote Play opened first (also from closed), then `XGAME start`: the session breaks, and
  the game's comes after 10 s. The other way round, a game that was started while Remote Play was closed cannot be reached; one started while it was
  open can, also by a session that begins later.
- Updates (2026-12-30, that PS3): Minecraft's seven, 1.56 GB, from Sony's server in 5 minutes, then installed oldest first in 14, 1.00 to 1.84. The list
  then has the game twice, the disc and its update (`GD`): the update's page starts the disc.
- Starting from the app (2026-12-30, that PS3): image loaded and game started in 4.7 s, `XGAME close` back in the menu in 15 s. Loading an
  image often starts the game by itself, not always.
- **A game closed during a Remote Play session** (2026-12-31, that PS3): twice the app closed a game while it showed it (02:39:53 and
  02:45:53 ET). The second time the log shows Remote Play connected to again 6 s into the close; both times the PS3 was gone after 15 s and
  back in its menu, with the helper, a minute later. An earlier close without a session succeeded. Now what plays ends first, 3 s pass, the game is closed, and
  nobody connects before the helper says `menu` and 2 s more (`games.rs` `Busy::until_it_is_back`, `play.rs` `end_for_a_close`). One round with
  Minecraft and a first version of this was fine: closed in 12 s, all of the menu back 10 s later, a picture again, 47 s watched.
  A game that hangs up by itself after running for 20 s (PS button) gets 10 s before anybody connects. Six short sessions in a row: not tried again.
  Minecraft closed three times with the final version (03:24, 03:26, 03:27 ET): fine each time. The game above took the PS3 with it even without a
  session (03:19:56), so connecting again is not the whole cause, or not the cause: what ends differently there is unknown.
  **Found on 2027-01-01, in our own programs:** the mode says "menu" some 6 s before the menu has put its parts together, and in those
  seconds the loader looked for a part of it four times a second (for ever, from its start on), and the helper with each question of the
  engine. Whether that was the cause is NOT known. Since loader 0.0.10, helper 0.0.17 and play 0.0.21 (`common/menu.h`, `MENU_RESTS`) nobody
  looks for 7 s after a game, the loader not at all once a start was good, `game_plugin` is asked nothing after `GAME_EXIT`, and the
  engine asks nothing at all for 7 s (`games.rs`, `LEFT_ALONE`; `/status` then repeats the last answer). On the real PS3 that night: put on over the
  network, files, copies, a save and Remote Play in the menu fine, one restart (28 s, all of them started by themselves). A game closed with
  them: not tried. With the older three, Minecraft was closed from the app's own page once more: fine, the page reconnected by itself, and
  the repeated start worked (the menu had ignored the first).
  A second device's engine still does not know of the first one's session; that one waits 10 s by itself when a game ends.

On other firmware most games do not allow Remote Play; the menu, PS1 games and many PSN titles do.

To find out on the PS3, in this order: does the controller work in the menu, in games? Does port 9293 answer
while Remote Play is open? Which games allow it (many do not)? Are AAC frames bare or with a header (both
work here)? Is the clock really 1/90000 s? Do paired phones and Vitas work: the notes are sure of the PSP's
start value only.

## Tools

- `scripts/install-ps3-sdk.sh` installs the open SDK (GCC 13.2, PSL1GHT; pinned nightly 2026-12-18)
  in `/opt/ps3dev` or `~/opt/ps3dev`. Done on the owner's Mac and Ubuntu PC on 2026-12-24: both
  built `ps3/hello` and PSL1GHT's VSH plugin template. Neither result has run on a PS3.
- `ps3/hello`: writes `/dev_hdd0/tmp/ps3upload-hello.txt` and ends, so that a test of "send and run"
  can be checked by reading a file.

## File formats

The compiler makes an ELF (64-bit, big-endian PowerPC). The PS3 starts it as a SELF, which is that ELF
in a signed container (it begins with `SCE\0`); a plugin is a PRX in the same container, a SPRX. The SDK
makes both on the computer (`make_self`, `make_sprx`). A loader of ours could take a plain ELF by
signing it on the computer first.

## Starting games and disc images (helper 0.0.11; from sources, nothing tried on a PS3)

- **The menu does the starting.** explore_plugin's interface 1, entry 6, takes commands by name: `close_all_list`,
  `focus_category game`, `focus_segment_index <item>`, `exec_push` (webMAN MOD, `include/init/vsh.h`). Opening Network > Remote
  Play this way was seen to work on the owner's PS3. `seg_device` is the disc, `seg_gamedebug` the item for /app_home.
- **A game of the internal drive**: Cobra maps `/app_home/PS3_GAME` to its folder (system call 8, 0x7964), then the menu's item for it
  is pressed. The item is only there when `category_game.xml` has `seg_gamedebug`; the helper looks first.
- **Closing**: game_plugin's interface 1, entry 3, with 0. Entry 8 tells the ID (at 4) and the title (at 0x14). The helper asks this
  once, and only when a game has been running for 8 seconds: while it starts, the menu moves its parts.
- **Disc images** (Cobra, `stage2/storage_ext.c`): eject (events 4 and 8), unload (0x702C), load (0x7024 PS3, 0x7025 DVD, 0x7026
  Blu-ray, 0x7027 PS1, 0x7028 PS2), insert (events 7 and 3). Loading while one is loaded or in is refused as busy. Parts `.iso.0`,
  `.iso.1`... up to 32. PS1 and PS2 take a list of tracks, from the .cue. **Seen on that PS3 (2026-12-27)**: a made-up PS3
  disc (`ps3/test/pretend_disc.py`) in after 1.4 s, its files at `/dev_bdvd`, and out again. The PS3 shows no disc when the
  image has its numbers only in the order of a PC: it reads the other ones. **2026-12-28**: a real game's image
  (`image.rs`, 3.9 GB, BLES01976) was loaded at 01:02:35 and ran by 01:02:51 without anybody telling it to start: probably the PS3's own
  disc auto-start. Its trophies were set up at once, and the helper went on answering while it ran.

## Found on 2026-12-24, second look (sources, nothing tried on a PS3)

- **Installing with nothing left to do on the PS3** (`XINSTALL`, helper 0.0.5): webMAN MOD and PS3HEN's own plugin
  (`henplugin/main.c`) load `game_ext_plugin` (0x16) through `xmb_plugin`'s `XMM0` interface, entry 3, and in the
  function it calls back use its interface 1: entry 0 (the page), then entry 34 (install this path). Built that way,
  tested on the computer with a pretend XMB. **Seen on that PS3 (2026-12-27)**: PS3Upload.pkg over itself, in place after 2 s;
  the menu shows "Install completed." until somebody presses Circle. The engine does it always (not with
  `PS3UPLOAD_INSTALL_BY_ITSELF=0`), and falls back to the waiting task when the PS3 refuses. Not tried on PS3HEN.
- **Fan** (`XFAN`): see "Fan and clock".
- **Picture of a running game**: webMAN's own screenshots stop at games too. What works there is the PS3's recorder
  (`rec_plugin`, up to 720p at 30, also as MJPEG). To try by hand: record to the drive and read the file while it
  grows. Reading video memory is slow by nature (about 16 MB/s is the published figure): the menu's picture can give 17
  a second at best.
- **Remote Play of games**: PS3HEN patches the three parts that refuse most games in memory (`premo_plugin`, `premo_game_plugin`, `game_ext_plugin`:
  `modulespatch.c`). The owner's firmware lets all of them through: see "A game that does not allow it" above.
- **RPCS3** runs signed `.sprx` files and the PS3's menu, but not Cobra's calls: good for trying install tasks
  (`/dev_hdd0/vsh/game_pkg`), not the loader.
- **Pairing** has functions of its own in the PS3's menu (`savePremoPSPInformation`, xsetting 0xCE27E884). They would
  not clash with its own writes; the layout of what they take is not known.

## A USB drive in the PS3 (seen 2026-12-27, helper 0.0.15, an old FAT32 stick of 16 GB)

It is `/dev_usb000`. Every byte compared: from the computer to it 1.5 MB/s with the full check, back 1.4 (Wi-Fi is the limit). On the PS3: to the
stick 4.8 MB/s, moved there 3.8, from it 7.3 (internal drive to itself: 8.2). Renaming, and a made-up disc image in its `PS3ISO` folder: found, in
the drive after 1.4 s, and out again. **An image over 4 GB (2026-12-30, helper 0.0.16)**: a made-up one of 4,356,900,864
bytes went there as `.iso.0` (0xFFFF0000 bytes) and `.iso.1`, 1.7 MB/s over Wi-Fi, 44 minutes with the check. In the drive the PS3 shows its one
file of 4,356,833,280 bytes whole; every byte of it is right, also where the parts meet, read at 13.8 MB/s. Nothing started by
itself. Not tried: a real game from there.

## Fan and clock (helper 0.0.16, loader 0.0.9; sources of 2026-12-27)

**Seen on that PS3 (2026-12-27, helper 0.0.15, in its menu)**: Balanced took the fan within 3 s, 28 to 40 %, and it went from 66 to 63 °C in 45 s;
back to Automatic it was the PS3's again, at 28 %, within 20 s. The clock was read, and a time server asked. Set in the menu, it was right at once (0 s off); after a restart it was 42 s behind
again, as before. A restart with the fan taken: see below. **Loader 0.0.9 and helper 0.0.16
through a restart (2026-12-28)**, a minute after they were put on: back after 27 s, 28 %, the fan the PS3's, Balanced still chosen, our loader
started with the PS3. Loader 0.0.8 had taken that quick restart for a crash and took itself out of the start list; 0.0.9 does not.

**To try on a real PS3**: `python3 scripts/first_test.py --care`, 5 minutes with somebody at the TV, in the order from safe to less
safe. Later, with a game: Balanced takes over near 68 °C and settles near 65 °C.

Sources: Cobra 8.5, `8.5/4.93/EVILNAT/PEX/SRC/stage2/fan_control.c` and `main.c` (github.com/xXEvilnatXx/Cobra-PS3 608ac4a),
webMAN MOD `include/poll/fancontrol*.h`, `include/feat/clock.h`, `include/www/www_start.h`, RPCS3 `sys_time.cpp`, `sys_ss.cpp`,
`cellRtc.cpp`, ps3-health `mod_clock.c` (github.com/lucasdaddiego/ps3-health).

**What Cobra does with the fan** (8.4 and 8.5 are the same; 8.3 nearly):
- PS3MAPI 0x2235 with 2, 3, 4, 5 starts a loop in the kernel for 60, 65, 70, 75 degrees. Every 3 s: warmer than that, 2 % faster;
  3 degrees cooler, 1.5 % slower, never below 33 %; from 80 degrees on 97 % and three beeps. 1 gives the fan to the PS3. 0x33 to
  0xFF sets a speed that stays, whatever happens: never offered.
- The loop begins 5 s after the call and looks for the first time 5 s later. Until then the fan has 40 %, and it goes on from 50 %.
  Another call within the 5 s is lost, or begins after "give it back": the helper waits 7 s between two (`FAN_SETTLES`).
- No restart is needed between modes. System call 389 (who, 2, speed) ends the loop when it runs. Before it runs it only sets the
  speed: so a hot PS3 gets 97 %, and one that needed more than 40 % keeps what it had, for those 10 seconds.
- Turning the PS3 off gives the fan back. **Restarting does not** (seen 2026-12-27, "Soft Reboot" in Evilnat's Power Options, the PS3's own menu
  can only turn off): the fan stayed at its last 61 %, a program still had it, and Cobra's loop did not run any more: at 56 °C it was still
  61 %, until helper 0.0.15 noticed after 100 s. At a low speed and with a warm game that would be dangerous. So, from loader 0.0.8 and
  helper 0.0.16 on: the first thing our loader does at a start is to give the fan back when it was ours (before the menu is there, also when that
  start ends right away); the helper does the same and begins anew; our own restart gives it back before; and nothing but `auto` is
  accepted unless PS3Upload starts with the PS3, which the helper turns on for it, and off again with `auto` when it was only for that.
  What is left: a PS3 that starts without any plugins (recovery menu, Cobra turned off) right after a restart with the fan taken.
- Cobra can also keep a mode in its own settings (`config.fan_speed`), and starts it with the PS3. We do not write those.
- webMAN MOD's own fan control sets speeds with 389 from its thread, and leaves the last one when it stops. It touches nothing in
  the first 15 s of a game; ours waits 20 s after a game began or ended.

**Smart** (`ps3/common/fan.h`): the helper only chooses between the PS3 and Cobra's loop. It looks every 5 s at the warmest chip.

| | Cobra has it from | keeps it below | back to the PS3 after 10 minutes at |
|---|---|---|---|
| Quiet | 72 | 70 | 64 |
| Balanced | 68 | 65 | 60 |
| Cool | 62 | 60 | 54 |

"From" is two looks in a row, or 4 degrees less when it rose by 4 within 30 s. Needed again within half an hour: it stays with
Cobra until the next choice or start. A minute too warm and not faster, or too cool and not slower: the loop does not run (another
program set a speed); it is told again, three times at most, then the PS3 has the fan and the app says so. Nothing is looked at
while nobody chose anything. `ps3/test/fan_sim.c` runs hours of it, also with the helper gone at any moment.

**The clock**: it counts in UTC (145, 146); the PS3 shows it with its time zone and summer time added (144: two numbers of 32 bits,
in minutes; `cellRtcGetCurrentClockLocalTime` does the same). The owner's was an hour behind, with a summer time that made up for
it: his menu was right and our Health page was not. So what is compared, and set, is what the PS3 shows. Its time zone stays.
- 146 was used on a real Super Slim with PS3HEN by ps3-health: it takes the time at once. Ours in the menu too (2026-12-27).
- What else there is: the clock chip (119 reads it, nobody sets it), the difference between chip and clock, which the menu keeps in
  its settings (`xsetting` 0x8B69F85A, `SaveDiffTime`), and a second clock for licences and trophies (866: 0x3002 reads, 0x3003 sets).
  webMAN MOD and Evilnat's toolbox write the last two. We write neither: they are settings, or cannot be undone. So a PS3 that is
  restarted goes by its old difference again (seen 2026-12-27: 42 s, as before): "Keep the PS3's clock right" is for that. Setting it once in the PS3's own
  Settings also writes the difference.

**A PS3 with an empty battery.** A CR2032 cell, in the CECH-2501A too, there under a metal shield (iFixit, guide 3237 and its
comments). It feeds the clock chip while the PS3 has no power; in standby the PS3 does that itself (owners in forums). Games, saves,
users and settings are on the drive and in the flash memory, how warm the fan lets it get is in the SYSCON's own EEPROM: none of that
needs the battery. Wrong with a lost clock: dates of files, saves and trophies, and signing in to PSN.
- After a power cut the PS3 asks for date and time **before its menu comes** (webMAN MOD presses a button there by itself until
  `explore_plugin` is up, `www_start.h`). Our loader runs by then and waits for the menu; it presses nothing. Any date will do: one
  before 2026-12-22 counts as lost. When the PS3 is turned off at that question, the loader takes it for a bad start and no longer
  starts with the PS3.
- With "Set the clock by itself after a power cut" (`XCLOCK auto on <minutes>`), a helper that finds a lost clock asks two time
  servers (Google and Cloudflare, by their published numbers, UDP 123, one second each) and sets it when they agree: every 30 s,
  later every 5 minutes, only in a quiet menu, on a thread of its own. The minutes are how far the PS3's time zone is off, so that
  the menu shows the right time. A clock that is only a little wrong is left alone.
- Off unless somebody chooses it: it was never tried on a PS3, it starts our helper together with the PS3, and it asks servers in
  the internet.

**Without a computer**: while the fan or the clock is to be looked after, the engine keeps the helper in
`/dev_hdd0/tmp/ps3upload/helper.sprx`, and the loader starts it when the menu has been quiet for 8 s. For the first thing it does by
itself after a start, the helper leaves `trying` there and takes it away 30 s later. Found at the next start, that one went wrong:
everything of this is off, and the app says so. Choices: `fan.txt`, `clock.txt`.
