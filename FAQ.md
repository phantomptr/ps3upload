# PS3Upload FAQ

## What do I need on the PS3?

A jailbroken one: custom firmware with **Cobra** turned on, or **PS3HEN**. PS3Upload does not jailbreak a PS3.
webMAN MOD is not needed; when it runs, PS3Upload can work with that too.

**PS3Upload is new.** So far it was tried on one real PS3 with custom firmware, and not on PS3HEN yet. The
[README](README.md) says what was tried and what was not. Copy your saves somewhere safe first.

## Which file do I download?

One for the PS3 and one for your computer or phone, both from the
[releases](https://github.com/phantomptr/ps3upload/releases):

| For | File |
|---|---|
| The PS3, always | `...-ps3.pkg` |
| Windows | `...-win-x64-setup.exe`; ARM PCs: `win-arm64`; without installing: `.zip` |
| Mac | `...-mac-arm64.dmg` (Apple silicon) or `...-mac-x64.dmg` (Intel) |
| Linux | `...-linux-x64.AppImage`, `.deb` or `.rpm`; ARM: `linux-arm64` |
| Android | `...-android.apk`; old 32-bit phones: `android-armv7.apk` |
| iPhone, iPad | `...-ios-unsigned.ipa`, sideloaded with AltStore or SideStore |

## How do I connect the first time?

1. Copy the `.pkg` to a FAT32 USB drive, plug it into the PS3 and install it: **Game > Package Manager > Install
   Package Files > Standard**.
2. PS3HEN: enable HEN first. Then open **PS3Upload** in the Game column. One beep: it runs in the background now.
3. In the app press **Find my PS3**.

After a restart of the PS3, open PS3Upload there again, or turn on **Start PS3Upload with the PS3** in the app.

## How do I see the PS3's picture with sound?

Through the PS3's own Remote Play. On the **Play** page press **Pair this computer** once: PS3Upload adds this computer
to the PS3's settings and restarts the PS3, after asking you. After that, **Remote Play** opens it on the PS3 by itself.
When the PS3 never had a Remote Play device, pair a PSP or PS Vita there once first.

The PS3 sends 480 x 272 at most, and leaves out the outer edge of the TV's picture. PS3Upload draws it anew in a higher
resolution: **Picture** on top of it has the settings. It pauses for a moment about every 19 seconds. It was tried in
the PS3's menu only; many PS3 games do not allow Remote Play at all.

**Want to see the whole menu, as sharp as on the TV?** Press **Menu picture** instead. It needs no pairing, but it is slower
and has no sound. It gets sharp when the menu stands still for some seconds.

## The PS3 says error 80010235

Its Remote Play page was ended by something else on the network. Close it and press **Remote Play** in PS3Upload again.

## The PS3 beeps three times

PS3Upload could not start, and the TV says why. Most often Cobra is off or HEN is not enabled.

## The PS3 does not start properly any more

Plugins that start with the PS3 can cause this, ours or somebody else's. PS3Upload takes itself out when its last
start went wrong. If that does not help:

- **PS3HEN:** hold **R2** while HEN gets enabled. No plugin starts that time.
- **Custom firmware:** start the PS3's recovery menu (PS3 off; hold the power button until it turns off again, then
  hold it until you hear two quick beeps) and leave it again with **Restart System**. On newer Cobra versions this
  puts the list of plugins aside. It can also leave Cobra turned off: turn it on again in your firmware's toolbox.

## macOS says "Apple could not verify" the app, or that it "is damaged"

PS3Upload is not signed with a paid Apple certificate, so macOS warns the first time. `SHA256SUMS` on the release
lists every file's checksum if you want to check yours.

- **macOS 15 and newer:** press **Done**, go to **System Settings > Privacy & Security**, scroll down and press
  **Open Anyway**. Once for the `.dmg` and once for the app.
- **Older macOS:** right-click the file, choose **Open**, then **Open** again.
- **Or in Terminal:** `xattr -dr com.apple.quarantine ~/Downloads/PS3Upload-*.dmg`

When macOS asks whether PS3Upload may find devices on your local network, allow it: your PS3 is one.

## Windows says "Windows protected your PC"

Windows warns about apps it does not know yet. Press **More info**, then **Run anyway**.

## Linux: the AppImage does not start

Make it runnable first: `chmod +x PS3Upload-*.AppImage`. Some systems also need FUSE 2 (Ubuntu: `sudo apt install
libfuse2t64`). Or take the `.deb` or `.rpm`. If the window stays blank: `WEBKIT_DISABLE_COMPOSITING_MODE=1
./PS3Upload-*.AppImage`.

## How does it work on a phone?

The whole app runs on the phone; no computer is needed.

- **Android:** choose **Files of this device**, or press **Allow access to files** so that large games are sent from
  where they are, without a copy. Sending goes on while you use other apps.
- **iPhone and iPad:** choose **Files of this device**, or put files into PS3Upload's folder in the Files app. iOS
  stops apps in the background: keep PS3Upload open while it sends. A transfer that was stopped goes on where it was.

## Can it run on a server or NAS (Docker)?

Yes: [engine/compose.yaml](engine/compose.yaml) explains the few values to set. There is no password: only let in
computers of your own network, and never open it to the internet. In a browser on another device, controllers and
the PS3's own Remote Play need https; the buttons on the screen, the keyboard and the menu's picture do not.

## Did my file arrive whole?

PS3Upload checks every file as it arrives, and after a power cut or a broken connection it goes on from the last part
that is right. To have it read once more from the PS3's drive, turn on **Check everything once more when it is on the
PS3's drive** before you send.

## Can I copy a disc game's folder?

Yes, the folder with `PS3_GAME` in it. Most disc games only start from a disc: choose **Save disc image (.iso)**, send that with
**Choose a disc image**, and start it in **Games** (custom firmware with Cobra). Others can be copied into the PS3's Game menu or
become a `.pkg`, and some need a package that replaces the program: [Game folders](docs/GAME_FOLDERS.md) explains it.
Copying a folder this way was not tried on a real PS3 yet.

## Can I use disc images (.iso)?

Yes: **Upload & Install > Choose a disc image**. PS3Upload finds out what it is and puts it into the folder for it (`PS3ISO`,
`PS2ISO`, `PSXISO`, `DVDISO` or `BDISO`). In **Games** you then put it into the PS3's drive or start it. This needs custom
firmware with Cobra; PS2 images do not work with PS3HEN. A copy that is still encrypted cannot start: PS3Upload says so. An
image over 4 GB goes onto a USB drive in parts, which the PS3 takes as one. On a real PS3 one
PS3 game's image was tried from the internal drive, and a made-up image over 4 GB from a USB drive; not PS1 or PS2 images.

## Can it send files from my NAS?

Yes. Connect your computer to the shared folder first, as you always do. Then it is there when you choose files, beside your
drives, or type its path. A file with a direct link works too: **Upload & Install > Enter a link**.

## It says that it cannot start a game

PS3Upload starts games through the menu's item for apps (`app_home`), which most custom firmware has. Without it, start the game on
the PS3. When something is open in the PS3's menu, close it first. A game that has just been closed needs some seconds until the
next one can start.

## Which languages does it speak?

21. It takes your device's language, and you can choose another one in **Settings**. The most common
messages from the PS3 and the engine are in your language too, rare ones are in English. No native speaker has checked
the translations yet: tell us what reads wrong.

## Games larger than 4 GB

USB drives for the PS3 are FAT32 and cannot hold a file over 4 GB. Send such files to the internal drive.
Only disc images of PS3 games can go there: PS3Upload sends them in parts.

## How do I update PS3Upload?

A dot at **Help** says that there is a newer version. Open it and press **Install version ...**: the app replaces itself
and starts again. Send or pause your transfers first. Where that button is missing (phones, Docker, the `.zip` files),
take the new file from the [releases](https://github.com/phantomptr/ps3upload/releases). On an iPhone, AltStore and
SideStore can do it with the source `https://ps3upload.phantomptr.com/altstore.json`.

When GitHub cannot be reached, the app gets the update from [SourceForge](https://sourceforge.net/projects/phantomptr/files/PS3Upload/)
by itself. It only takes files with our signature, wherever they come from. You find the same files there for a phone, too.

Updating from inside the app was tried on a Mac, not on Windows or Linux yet. If it does not work, take the new file from the
releases and tell us.

On the PS3 there is nothing to do: the app brings what runs there up to date by itself.

## How do I report a problem?

Open **Bug Report** in the app, press **Save a bug report** and add the file to an
[issue](https://github.com/phantomptr/ps3upload/issues/new/choose). Or ask on the
[UndefinedLab Discord](https://discord.gg/fzK3xddtrM).

## I found a security problem. Where do I report it?

Privately, please: **[Report a vulnerability](https://github.com/phantomptr/ps3upload/security/advisories/new)** on GitHub.
Only you and the maintainer can read it. Not in a public issue and not on Discord. What to write, and what happens next:
[SECURITY.md](https://github.com/phantomptr/ps3upload/blob/main/SECURITY.md).
