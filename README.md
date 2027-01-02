<p align="center">
  <a href="https://ps3upload.phantomptr.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="branding/logo-dark.svg">
      <img src="branding/logo.svg" alt="PS3Upload" width="440">
    </picture>
  </a>
</p>

<h3 align="center">Send games and files to your jailbroken PS3, control it, and look after it.<br>From your computer, phone or browser.</h3>

<p align="center">
  <a href="https://ps3upload.phantomptr.com/"><img alt="Website" src="https://img.shields.io/badge/Website-1769ff?style=for-the-badge"></a>
  <a href="#get-started"><img alt="Get started" src="https://img.shields.io/badge/Get_started-0d2f66?style=for-the-badge"></a>
  <a href="FAQ.md"><img alt="Questions and answers" src="https://img.shields.io/badge/FAQ-0d2f66?style=for-the-badge"></a>
  <a href="https://discord.gg/fzK3xddtrM"><img alt="UndefinedLab on Discord" src="https://img.shields.io/badge/Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white"></a>
</p>

<p align="center">
  Windows · macOS · Linux · Android · iPhone and iPad · Docker &nbsp;|&nbsp; 21 languages &nbsp;|&nbsp; free, <a href="LICENSE">GPL-3.0</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/assets/shots/home-dark.webp">
    <img src="site/assets/shots/home-light.webp" alt="PS3Upload's Home screen: a connected PS3 with its temperatures, and the way to everything else" width="880">
  </picture>
</p>

<table>
  <tr>
    <td width="42%"><picture><source media="(prefers-color-scheme: dark)" srcset="site/assets/shots/games-dark.webp"><img src="site/assets/shots/games-light.webp" alt="Games: large pictures, and how much room each one takes"></picture></td>
    <td width="42%"><picture><source media="(prefers-color-scheme: dark)" srcset="site/assets/shots/play-dark.webp"><img src="site/assets/shots/play-light.webp" alt="Play: the PS3's picture with sound, full screen and Stop"></picture></td>
    <td width="16%"><img src="site/assets/shots/phone-play-upright.webp" alt="On a phone: the picture above, a full controller below"></td>
  </tr>
  <tr>
    <td align="center"><b>Your games</b>, and the room they take</td>
    <td align="center"><b>Play</b> and control the PS3 from here</td>
    <td align="center"><b>On a phone</b></td>
  </tr>
</table>

<p align="center"><sub>The games in these pictures are made up.</sub></p>

> **Early version, not released yet.** So far it was tried on one real PS3, a Slim (CECH-2501A) with custom firmware 4.93: opening
> PS3Upload, sending files and copying them back, copying and moving on the PS3 and to and from a USB drive in it, installing a package, the games list,
> temperatures, the fan target, starting PS3Upload with the PS3, seeing and controlling the menu, Remote Play in the menu
> and in one game (up to its first screen), starting that game from the app and closing it, its disc image and its updates, Smart cooling for two days; with made-up ones also backing up a save and putting it
> back, and a disc image over 4 GB on a USB drive, in parts. **Not tried yet:** PS3HEN, playing a game for longer in Remote Play, a real game's save, copying a disc game's folder,
> a game from a USB drive, the phone apps
> with a real PS3 (they ran in simulators), and updating the app from inside itself on Windows and Linux. Please report what
> does not work there. Copy your saves somewhere safe first.
>
> **Known problem:** on that PS3, closing LittleBigPlanet 3 from the app was followed by a restart of the PS3, three times. The cause is not
> known yet. Save in the game before you close it from the app.

## What it does

**Games and packages**

- Installs packages from the computer: a game is unpacked while it is sent, so the PS3 needs no room for the package
  itself. One short step is left on the PS3, so that it lists the game
- Copies a disc game's folder (`PS3_GAME`) into the PS3's Game menu, or saves it as a `.pkg`. Updates and add-ons in the
  folder can be chosen along with it. A game whose program only starts from a disc is refused:
  [Game folders](docs/GAME_FOLDERS.md)
- Makes a disc image (`.iso`) of a disc game's folder, for games that only start from a disc
- Sends disc images (`.iso`) of PS3, PS2 and PS1 games: it finds out what each one is, shows its title and picture, and says
  when one is still encrypted. `.zip` and `.7z` files are unpacked first
- Gets a file from a link, also from a NAS at home, and sends it on. Network folders your computer is connected to can be chosen
  like any other
- Starts and closes games on the PS3, and puts disc images into its drive or takes them out (on a real PS3
  only a made-up image was tried yet)
- Gives every game a page: its pictures, version, size, saves and data, and a look for updates on Sony's server when you ask
- Backs saves up and puts them back, by hand or by itself when they changed. The newest 10 states of each are kept, and an older
  one goes back from the list
- Shows a game's trophies, says what may be wrong when it does not start, looks for updates of all games at once, and counts how long you play while
  PS3Upload is open

**Files**

- Sends files and folders, pauses them, and goes on where they stopped, also after the app was closed. Drop them on the
  window, or choose them
- Checks every file as it arrives, and again on the PS3's drive if you ask. A file on the PS3 is only replaced once the
  new one is complete. After a break it goes on from the last part that is right
- One that waits can go first; a speed limit; the computer stays awake; the PS3 can turn itself off when all is sent
- Finds files on a whole drive by name, and shows texts and pictures without copying them
- Browses the PS3's drives: new folder, rename, delete, copy to your computer, for one or several files at once
- Copies and moves on the PS3 itself, for example a game to a USB drive, without the network. A moved original is deleted
  only after its copy was compared (from one drive to another: not tried on a real PS3 yet)

**Play**

- Controls the PS3 with a controller, the keyboard, the mouse or the buttons on the screen, set up as you like them
- Opens the PS3's own Remote Play with one press, with picture (the whole screen, 60 pictures a second, or 120 on a screen that can show them) and sound, and closes
  it again. Saves pictures and clips. For that you pair this computer once on the Play page: it adds one device to the PS3's settings and restarts the PS3, after asking you. A PS3
  that never had a Remote Play device needs one PSP or PS Vita paired there first
- **Start and play here** starts a game and shows it in the window at once. Remote Play goes on when a game starts in it, and when it ends. A game that was not made for
  Remote Play comes with a smaller picture (480 x 272); on a PS3 without custom firmware it may not come at all
- Or shows the PS3's menu without Remote Play: slower, without sound, and not in games
- Beside the picture: close the game, start another one, choose the cooling, and keep the last half minute (instant replay)
- A phone in the same network can be the controller: scan a code, allow it. Controls of its own for each game, and macros
- Can take the picture from a capture device on the computer (not tried with a PS3 yet)

**The console**

- Health: whether it is too warm, full, or its clock is wrong, with a button for what helps
- Shows the photos and videos on the PS3, and copies them to your computer
- Shows what takes the room on the PS3, and cleans up: sent packages, unfinished files, installs nobody finished
- Shows temperatures, fan and free space; can keep the PS3 cool, by itself or below a temperature (custom
  firmware with a recent Cobra); sets its clock; shows a message on the TV; restarts the PS3 or turns it off
- Can start with the PS3, and turns that off by itself when a start goes wrong
- Runs a plugin (.sprx) of yours on the PS3

**And**

- Finds your PS3 on your network
- Speaks 21 languages
- Can stay in the menu bar (Mac) or the system tray when its window is closed, and write to your phone when something is done or
  goes wrong (ntfy, Discord, Telegram, or your own address)
- Lets an AI assistant on your computer work with the PS3 (MCP, at `http://127.0.0.1:19510/mcp`), and your own scripts:
  [how](docs/MCP.md). You can let assistants only look
- Updates itself on a computer when you say so, and brings the part on the PS3 up to date
- Saves a bug report without addresses and passwords

It does not leave changes in the PS3's system files. Remote Play pairing writes one device slot in the PS3's
settings after confirmation and restarts the console; nothing else in its system files is changed.

## Get started

A PS3 with custom firmware (Cobra) or PS3HEN, on the same network as your computer or phone.

**There is no release yet.** Once there is one, take two files from the
[releases](https://github.com/phantomptr/ps3upload/releases): the one for the PS3, and the one for
your computer or phone (the [FAQ](FAQ.md#which-file-do-i-download) lists them).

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
- The app listens on your own computer or phone only; the Docker image also answers the addresses you let in. Once a day it asks GitHub (or SourceForge, when GitHub does not answer) whether there is a newer version;
  it sends nothing about you or your PS3. When you press **Look for updates** on a game's page, it asks Sony's update server
  for that game's ID, as the PS3 does.

## Build it

Needs Rust and Node.js.

```bash
make run    # the app in your browser, at http://127.0.0.1:19510
make app    # the desktop app
make demo   # a pretend PS3 to try it with
make check  # what CI checks
```

The name in the logo is set in Titan One (SIL Open Font License, `branding/fonts`). The picture of the PS3 is made larger with
Anime4K's upscaler (MIT) and AMD FidelityFX Super Resolution 1 (MIT), and many controllers are known from
SDL_GameControllerDB (zlib): `LICENSES`. The decoder for ATRAC3 sound is written after FFmpeg's (LGPL 2.1 or later).

How it is made: `ps3/` is what runs on the PS3 ([how it starts](docs/LOADERS.md)), `engine/` does the work on your
computer, and `client/` is the app's window. The siblings are [PS4Upload](https://github.com/phantomptr/ps4upload) and
[PS5Upload](https://github.com/phantomptr/ps5upload).

Something wrong? [Report it](https://github.com/phantomptr/ps3upload/issues/new/choose). Want to help? See
[CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md). Please read the
[DISCLAIMER](DISCLAIMER.md).

GPL-3.0-or-later. Not affiliated with Sony or with webMAN MOD.
