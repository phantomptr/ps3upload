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

Guard: the loader puts `/dev_hdd0/tmp/ps3upload/starting` when it starts, and takes it away after two minutes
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
  80010235: never only look whether that port is open. Games in Remote Play were not tried.
- **The large picture** (2026-12-27, that PS3): asked with `PREMO-Video-Codec-Ability: M4HD,...` and
  `PREMO-Video-Resolution: 720x480` (`WISHES` in `premo.rs`), it sends MPEG-4 part 2 (packets of kind 0xFA) with that size, 30 a
  second, a whole one every second, up to 2.5 Mbit/s (the menu takes about 1), and **all of the TV's picture**. It does not
  offer that by itself. No browser plays this kind: `client/src/mpeg4.ts` decodes it, in a worker (`mpeg4.worker.ts`), 2 ms a
  picture on an M1 Max. Up to 864x480 is allowed, but 720x480 is what the PS3 draws: anything else is less sharp (0.8 to 3 dB, measured on pictures of the menu). Not tried in a game: there it may give H.264 or
  a smaller size, which play too. While somebody plays, the TV's own picture in the video memory only says "Remote Play
  in Progress"; the menu is drawn in the same place for a seventh of the time, so it cannot be read from there.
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
Most games do not allow Remote Play; the menu, PS1 games and many PSN titles do.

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
  image has its numbers only in the order of a PC: it reads the other ones. Not tried: a real game's image, starting it.

## Found on 2026-12-24, second look (sources, nothing tried on a PS3)

- **Installing with nothing left to do on the PS3** (`XINSTALL`, helper 0.0.5): webMAN MOD and PS3HEN's own plugin
  (`henplugin/main.c`) load `game_ext_plugin` (0x16) through `xmb_plugin`'s `XMM0` interface, entry 3, and in the
  function it calls back use its interface 1: entry 0 (the page), then entry 34 (install this path). Built that way,
  tested on the computer with a pretend XMB. **Seen on that PS3 (2026-12-27)**: PS3Upload.pkg over itself, in place after 2 s;
  the menu shows "Install completed." until somebody presses Circle. The engine does it always (not with
  `PS3UPLOAD_INSTALL_BY_ITSELF=0`), and falls back to the waiting task when the PS3 refuses. Not tried on PS3HEN.
- **Fan** (`XFAN`): Cobra's PS3MAPI 0x2235 with 2 to 5 keeps 60, 65, 70 or 75 degrees, never under 33 % and at 97 %
  from 80 degrees on; 1 gives the fan back to the PS3 (`fan_control.c`). HEN has nothing like it.
- **Picture of a running game**: webMAN's own screenshots stop at games too. What works there is the PS3's recorder
  (`rec_plugin`, up to 720p at 30, also as MJPEG). To try by hand: record to the drive and read the file while it
  grows. Reading video memory is slow by nature (about 16 MB/s is the published figure): the menu's picture can give 17
  a second at best.
- **Remote Play of games**: PS3HEN patches the three parts that refuse most games (`modulespatch.c`); Cobra 8.5 has
  no such patch. Somebody else's test shows a forced game coming as MPEG-4 with ATRAC3 sound, which `premo.rs` cannot
  play: decoders first.
- **RPCS3** runs signed `.sprx` files and the PS3's menu, but not Cobra's calls: good for trying install tasks
  (`/dev_hdd0/vsh/game_pkg`), not the loader.
- **Pairing** has functions of its own in the PS3's menu (`savePremoPSPInformation`, xsetting 0xCE27E884). They would
  not clash with its own writes; the layout of what they take is not known.
