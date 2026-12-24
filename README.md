# PS3Upload

Send files and packages from your computer to a jailbroken PS3, and copy files back.

**Early version. Not tested on a real PS3 yet.** It is built from webMAN MOD's source code and
tested against a pretend PS3.

## What it does

- Finds your PS3 on your network
- Sends files and folders, pauses them, and goes on where they stopped, also after the app was closed
- Compares the size of every file after sending, and its content too if you ask. A file on the PS3
  is only replaced once the new one is complete
- Sends a package and starts its install
- Browses the PS3's drives: new folder, rename, delete, copy to your computer
- Shows temperatures, fan, free space and firmware; restarts the PS3 or turns it off

It does not touch the PS3's own system files.

## What you need

- A PS3 with custom firmware or HEN, on the same network as your computer
- [webMAN MOD](https://github.com/aldostools/webMAN-MOD) on the PS3:
  1. Copy its installer package to a FAT32 USB drive and plug it into the PS3.
  2. On the PS3: **Game > Package Manager > Install Package Files > Standard**.
  3. Start the new webMAN MOD icon in the Game column, then restart the PS3.
  4. Open `http://<the PS3's address>` in a browser. If a page appears, the PS3 is ready.

## Good to know

- USB drives for the PS3 are FAT32 and cannot hold a file larger than 4 GB. Send those to the
  internal drive.
- Installs start only from the PS3's home menu, not while a game runs.
- webMAN MOD has no password unless you set one: anyone on your network can reach your PS3. Do not
  open its ports to the internet.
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
