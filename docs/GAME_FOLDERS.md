# Game folders, packages and DLC

A downloaded PS3 disc game can be a folder rather than an ISO. Its playable game lives in
`PS3_GAME`; the other top-level folders on the disc are for things around the game.

PS3Upload has a **Game folder** action on **Upload & Install**. It inspects the folder, leaves the
source untouched, and then offers three results:

- **Save disc image (.iso)** writes `<TITLE_ID>.iso` beside the game folder (`ps3upload-core/src/image.rs`). This is the way for
  a game whose `EBOOT.BIN` is disc-formatted: Cobra shows the image to the PS3 as its disc. Everything of the disc goes in but
  `PS3_UPDATE`. Send it with **Choose a disc image** and start it in **Games**. Custom firmware with Cobra only.
- **Copy to PS3 Game menu** sends only `PS3_GAME` into `/dev_hdd0/game/<TITLE_ID>` and registers
  that game with the PS3's own installer. A new copy is collected under
  `/dev_hdd0/tmp/ps3upload/install` and moved into place only when complete. It does not need a
  launcher such as webMAN MOD, but PS3Upload's helper must be open on the PS3. When the dump's
  `EBOOT.BIN` is disc-formatted, the dialog requires a package that replaces the executable (such
  as the disc's CFW/HEN patch) to be selected before Copy becomes available. Selected packages are
  queued after the base game; one that the helper safely leaves whole, such as an installer with
  paths outside its own folder, appears in the PS3's Package Manager and needs Install confirmed there.
- **Save .pkg on this computer** writes `<TITLE_ID>.pkg` beside the game folder. The package is
  streamed to disk and verified by reading its index back. It can be installed through PS3Upload
  or the console's package manager on custom firmware or PS3HEN. It is only offered when the game
  has an executable that can start as a Game-menu entry; disc-formatted executables are refused
  instead of producing a package that fails on the console.

The original folder is never changed. Only the copy of `PARAM.SFO` placed on the PS3 or inside the
package changes `CATEGORY` from `DG` (disc game) to `HG` (game on the hard drive). A GameExec
package needs `HG`; a folder launcher expects the original `DG`.

## What is used and what is left out

| Part of a disc folder | Used for a game package or game-menu copy? | Why |
| --- | --- | --- |
| `PS3_GAME` | **Yes** | The game: `PARAM.SFO`, `ICON0.PNG`, `USRDIR/EBOOT.BIN`, data and trophies |
| `PS3_EXTRA` | **Optional, one package at a time** | Extra `.pkg` files placed on this disc, often updates, DLC or patches |
| `PS3_UPDATE` | **No** | The PS3 system firmware installer bundled on a disc |
| `PS3_CONTENT` | **No** | Optional disc bonus videos and other extra content |
| `PS3_DISC.SFB` | **No** | Tells the optical-drive firmware about the disc; an installed game does not need it |

Files that computers add (`._*`, `.DS_Store`, `Thumbs.db`, `desktop.ini`) are skipped. Links are
not followed. If links exist, the screen says how many were left out.

## How a game package is made

- Content type is `GameExec` (`5`) and package type is `0x0E`.
- The content ID is taken from `PARAM.SFO` if it is already valid and names this title; otherwise
  it is `UP0001-<TITLE_ID>_00-0000000000000000`.
- The package's `PARAM.SFO` is a copy with `CATEGORY=HG`; every other game file is copied byte for
  byte. `USRDIR/EBOOT.BIN` is stored as a regular file and is not re-signed.
- Before making a package, PS3Upload reads the SELF header. A `DG` game whose executable has SELF
  application type `4` (a signed disc executable) is refused: on the PS3 it fails at launch with
  `80029530` (`SCE_NP_DRM_ERROR_FORMAT`). A `DG` game with an NPDRM-formatted executable (type `8`),
  or a PSN/homebrew `HG` game, is eligible.
- The data are encrypted and finalised in the same layout that the open PSL1GHT SDK's `pkg` and
  `package_finalize` tools produce. This is a custom-firmware/PS3HEN package, not a Sony-signed
  package for an unmodified PS3.

PS3Upload does not contain disc decryption keys or an executable re-signer. It will not pretend a
disc-formatted executable has become self-contained.

## Safe to stop

- Making a package shows its progress and can be stopped; it is written under a hidden name and gets its real one
  at the end. It first checks that the drive has room.
- A copy asks before it replaces a game with the same title ID. When a *new* game is copied, it is collected
  aside and moved into place at the end. A game that is *replaced* is written over file by file: a copy that is
  cancelled half way can leave it unable to start until it is copied again.
- The chosen packages wait for the game: they pause, resume and are cancelled with it.
- An update or add-on that installs into the copied game's folder keeps the game's `CATEGORY=HG`. With its own
  `GD` the PS3 would take the game for data and leave it out of the Game menu.

## Checked on this computer

- A menu-ready synthetic folder produced a finalized package; independent decryption checked every
  payload byte, the patched `PARAM.SFO`, header size, archive size and trailing SHA-1. A synthetic
  disc-only executable (`DG`, application type 4) was refused before any output was written.
- The real helper source and engine completed a game-folder copy into
  `/dev_hdd0/game/TEST00001`, with the patched `PARAM.SFO`, its icon, and an XMB install task.

## How a disc image is made

- ISO 9660 with two lists of the same files: names in capitals, and as they are (Joliet, level 3). The PS3 shows the second one.
- Sector 0 says that one region, all of it, is not encrypted; sector 1 has `PlayStation3` and the title ID.
- A file over 4 GB has several records. Names of up to 100 plain characters; two that differ only in "a" and "A" are refused.

## Checked on a real PS3

On a CECH-2501A with custom firmware 4.93 (Cobra 8.5), 2026-12-25:

- A `.pkg` made from a disc folder was installed through PS3Upload and appeared in the Game column with its
  picture and title.
- With its disc-formatted executable the game stopped at once with error `80029530`
  (`SCE_NP_DRM_ERROR_FORMAT`). Since then PS3Upload refuses to make such a package.

2026-12-28: a made-up disc of 86 files (long names in capitals and small letters, 80 in one folder, an empty one) made into an
image, loaded, and read back from `/dev_bdvd`: every file the same.

Not checked on a real PS3: a real game's image, a game copied this way that is played for longer, add-ons installed after it, and
PS3HEN.

## Sources consulted

- PSL1GHT: `tools/sfo_pkg/pkg.c`, `ppu_rules` and `tools/geohot/package_finalize.c` (GPL-3.0-or-later)
- PKG Manager for PS3: `docs/DETAILS.md`, `source/content/ps3/ps3_pkg_install.cpp`, and
  `source/content/ps3/ps3_install_task.cpp` (GPL-3.0-or-later)
- RPCS3: `rpcs3/Crypto/unpkg.cpp`, `rpcs3/Crypto/unpkg.h`, and `rpcs3/Emu/System.cpp`
- webMAN MOD: `include/mount/mount_misc.h`, `include/mount/mount.h`, and `include/scan/games_xml.h`
- The package rules printed by the SDK's `make_package_npdrm` tool: GameExec belongs with `HG`, and
  GameData with `GD`.
