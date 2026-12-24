# Running our own programs on a PS3

> **Decision (owner, 2026-12-24): PS3Upload does not rely on webMAN.** Way E below is what we build:
> `ps3/loader` (a plugin that waits on TCP 9021), `ps3/setup` (an app in the Game column that starts
> it, without touching what runs at boot) and `ps3/payload-hello` (the first thing to send). Next:
> installs from the helper (`ps3/helper` has files, status, messages and power). webMAN support stays as an option.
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

- Start in the PS3's recovery menu (safe mode): Evilnat's Cobra then renames `boot_plugins.txt` to
  `.bak` by itself (`modulespatch.c`).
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

`ps3/setup` beeps three times on a PS3 without these calls; it should tell the reason on the screen.

## Installing packages without webMAN

Built (`install.rs`, `pkg.rs`), tested against our helper's source, **not on a PS3**:
- **Games, updates, homebrew** are decrypted and unpacked on the computer while they are sent. A new one is
  collected in `/dev_hdd0/tmp/ps3upload/install/<content ID>` and moved to `/dev_hdd0/game/<title>` at once.
- The XMB lists only what its own installer has seen, so an install task with a tiny package (PARAM.SFO and
  the icon) goes to `/dev_hdd0/vsh/game_pkg/8000000x`. The person installs that once on the PS3.
- **Themes and the rest** go whole into such a task.

To find out on the PS3: does the XMB show a new task without a restart? Can our plugin start the waiting
install by itself (webMAN does, through `game_ext_plugin`)? Then nothing is left to do on the PS3.

## Remote control and Remote Play (looked at 2026-12-24, nothing tried)

- **Controller:** a plugin can add one of its own (ps3-gippad, proven on a real 4.93). webMAN takes pictures
  of the XMB. Together: driving the menu from the computer.
- **Live picture:** the PS3's own Remote Play. Known from PsOldRemotePlay's notes (its claims, not checked):
  discovery over UDP ("SRCH"), an HTTP session at `/sce/premo/session`, video as AES-128-CBC packets.
  Its client cannot register a new device: one value of the key is unknown. Decoding, sound and input are
  not done there either.
- Our helper runs inside the XMB, where the registered devices are kept, so it may be able to register the
  computer itself and go around that. That is the first experiment. The project has no licence: learn
  from its notes, do not copy its code.
- Sony's own PC program was made for its own laptops; a patched one for Windows is around. It asks people to
  switch off their virus scanner, so do not recommend it.
- Many games do not allow Remote Play; which ones do on this firmware is not known.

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
