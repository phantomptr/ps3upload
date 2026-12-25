<img src="logo.png" alt="PS3Upload" width="420">

# PS3Upload

Send files and packages from a computer or phone to a jailbroken PS3, and copy files back. For Windows, macOS, Linux,
Android, iPhone and iPad, and as a Docker image for a home server.

[![UndefinedLab on Discord](https://img.shields.io/badge/discord-UndefinedLab-5865F2?logo=discord&logoColor=white)](https://discord.gg/fzK3xddtrM)

**Early version. Not tested on a real PS3 yet.**

## What it does

- Finds your PS3 on your network
- Sends files and folders, pauses them, and goes on where they stopped, also after the app was closed
- Compares the size of every file after sending, and its content too if you ask. A file on the PS3
  is only replaced once the new one is complete
- Installs packages from the computer: a game is unpacked while it is sent, so the PS3 needs no room for
  the package itself. One short step is left on the PS3, so that it lists the game
- Converts a disc-layout game folder (`PS3_GAME`) into a `.pkg`, or copies only the playable game into
  the PS3's Game menu; optional update, DLC and executable-patch packages can be selected separately,
  and disc-only executables are refused rather than producing a package that cannot start
- Lists the games and saves on the PS3 with their pictures; backs saves up and puts them back
- Browses the PS3's drives: new folder, rename, delete, copy to your computer
- Controls the PS3 from the computer, with a controller, the keyboard or buttons on the screen
- Shows the PS3's menu here while you control it. Slower than Remote Play and without sound, and not in games
- Or shows picture and sound through the PS3's own Remote Play, when a PSP, PS Vita or phone was paired with that
  PS3 before
- Opens Remote Play on the PS3 when you want it, and closes it again
- Pairs this computer for Remote Play from the Play page; PS3 pairing writes one device to the console's settings
  and restarts it, after an explicit confirmation. A PS3 that has never set up Remote Play device places needs
  one PSP or PS Vita pairing there first
- Can start with the PS3, and turns that off by itself when a start goes wrong
- Shows temperatures, fan and free space; can keep the PS3 below a temperature (recent Cobra); restarts the PS3 or turns it off
- Runs a plugin (.sprx) of yours on the PS3
- Lets an AI assistant on your computer work with the PS3 (MCP, at `http://127.0.0.1:19510/mcp`)
- Saves a bug report without addresses and passwords, and says when there is a newer version

It does not leave changes in the PS3's system files. Remote Play pairing writes one device slot in the PS3's
settings after confirmation and restarts the console; nothing else in its system files is changed.

## What you need

A PS3 with custom firmware (Cobra) or PS3HEN, on the same network as your computer or phone.

1. Copy `PS3Upload.pkg` to a FAT32 USB drive and plug it into the PS3.
2. On the PS3: **Game > Package Manager > Install Package Files > Standard**.
3. Open **PS3Upload** in the Game column (PS3HEN: enable HEN first). It beeps once and goes back to the menu; it now waits in the
   background. Three beeps: it could not start, most often because Cobra or PS3HEN is not on; the TV says why.
   Do this again after every restart of the PS3, or turn on **Start PS3Upload with the PS3** in the app.
4. Start PS3Upload on your computer or phone and choose **Find my PS3**.

If you use webMAN MOD, PS3Upload can work with that too.

The [FAQ](FAQ.md) has more: which file to download, the first start on a Mac or on Windows, phones, Docker, and what
to do when the PS3 does not start properly.

## Good to know

- USB drives for the PS3 are FAT32 and cannot hold a file larger than 4 GB. Send those to the
  internal drive.
- While PS3Upload runs on the PS3, every device on your home network can use it too: read and change files and
  run programs on the PS3. There is no password. Use it on a network you trust, and never open its ports
  to the internet.
- The app listens on your own computer or phone only; the Docker image also answers the addresses you let in. Once a day it asks GitHub whether there is a newer version;
  it sends nothing about you or your PS3.

## Build it

Needs Rust and Node.js.

```bash
make run    # the app in your browser, at http://127.0.0.1:19510
make app    # the desktop app
make demo   # a pretend PS3 to try it with
make check  # what CI checks
```

The name in the logo is set in Titan One (SIL Open Font License, `branding/fonts`).

Something wrong? [Report it](https://github.com/phantomptr/ps3upload/issues/new/choose). Want to help? See
[CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md). Please read the
[DISCLAIMER](DISCLAIMER.md).

GPL-3.0-or-later. Not affiliated with Sony or with webMAN MOD.
