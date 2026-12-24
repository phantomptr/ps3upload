# PS3Upload

Send files and packages from your computer to a jailbroken PS3, and copy files back.

**Early version. Not tested on a real PS3 yet.**

## What it does

- Finds your PS3 on your network
- Sends files and folders, pauses them, and goes on where they stopped, also after the app was closed
- Compares the size of every file after sending, and its content too if you ask. A file on the PS3
  is only replaced once the new one is complete
- Installs packages from the computer: a game is unpacked while it is sent, so the PS3 needs no room for
  the package itself. One short step is left on the PS3, so that it lists the game
- Browses the PS3's drives: new folder, rename, delete, copy to your computer
- Shows temperatures, fan and free space; restarts the PS3 or turns it off

It does not touch the PS3's own system files.

## What you need

A PS3 with custom firmware (Cobra), on the same network as your computer.

1. Copy `PS3Upload.pkg` to a FAT32 USB drive and plug it into the PS3.
2. On the PS3: **Game > Package Manager > Install Package Files > Standard**.
3. Open **PS3Upload** in the Game column. It beeps once and goes back to the menu; it now waits in the
   background. Do this again after every restart of the PS3.
4. Start PS3Upload on your computer and choose **Find my PS3**.

If you use webMAN MOD, PS3Upload can work with that too.

## Good to know

- USB drives for the PS3 are FAT32 and cannot hold a file larger than 4 GB. Send those to the
  internal drive.
- While PS3Upload runs on the PS3, other computers on your home network can reach it too. Do not open
  its ports to the internet.
- The app listens on your own computer only.

## Build it

Needs Rust and Node.js.

```bash
make run    # the app in your browser, at http://127.0.0.1:19510
make app    # the desktop app
make demo   # a pretend PS3 to try it with
make check  # what CI checks
```

GPL-3.0-or-later. Not affiliated with Sony or with webMAN MOD.
