# Changelog

What's new in PS3Upload, written for humans.

---

## Unreleased

The first version. So far it was tried on one real PS3, a Slim with custom firmware: opening it, updating it over the network,
sending files and copying them back, copying and moving on the PS3 and to and from a USB drive in it, installing a package, the games list, temperatures, the
fan target, starting with the PS3, seeing and controlling the menu, Remote Play in the menu and in one game (up to its first
screen), starting that game from the app and closing it, its disc image and its updates, Smart cooling for two days; with made-up ones also backing up a save and putting it back, and a disc image over
4 GB on a USB drive, in parts.

**Please try these and tell us how it went.** We could not try them ourselves. **Bug Report** in the app puts together what helps, or write to us on GitHub or Discord:

- a PS3 with PS3HEN
- closing a game from the app: does the PS3 come back to its menu, and how long does it take?
- playing a game for longer in Remote Play, and which games show a picture there
- backing up the save of a real game and putting it back (keep a copy of your own)
- copying a disc game's folder, and a game from a USB drive
- the phone apps with a real PS3 (they ran in simulators)
- updating the app from inside itself on Windows and Linux

**Known problem:** on our PS3, closing LittleBigPlanet 3 from the app was followed by a restart of the PS3, three times. We do not know the
cause yet. This version leaves the PS3 alone for some seconds after a game, which may help; that was not tried with a game. Save in the game
before you close it from the app. That game also had sound but no picture in Remote Play.

- Remote Play shows when it is waiting for a new picture. If only sound comes through repeatedly, it suggests the TV or a capture device.
- On Minecraft BLES01976, the English “PlayStation™Network: Disabled” notice can be dismissed automatically during Remote Play at 720×480. Sign-in and terms are left to the player.
- A page thanks everyone who gave something: a star for each, and their names.
- For multiple disc copies, the running badge follows the mounted image and shared updates count once in the storage total.
- Closing PS3Upload while transfers run asks for a second click, and so does stopping a transfer that has begun.
- A game that runs on the PS3 cannot be moved, renamed or replaced by accident.
- Send files and folders to a jailbroken PS3 over the network, pause them and go on later, and copy files back.
- Before you send something PS3Upload says how much it is and about how long it takes, once it knows how fast your PS3 is.
  Activity says how long everything that waits still needs.
- One that waits can go first, transfers can be slowed down so that others can use the network, the computer stays awake for them,
  and the PS3 can turn itself off when everything was sent.
- Messages to your phone when transfers are done or stop, or the PS3 gets too warm: by ntfy, Discord, Telegram or your own address.
- Look at texts and pictures on the PS3 without copying them, read what PS3Upload did last, and choose how large everything is.
- PS3Upload counts how long you play while it is open. Home shows what you played last.
- Install packages from the computer: the game is unpacked while it is sent.
- Copy the folder of a disc game into the PS3's Game menu, or save it on the computer as a `.pkg`. You see how far it
  is and can stop it, and PS3Upload asks before it replaces a game that is there. Updates and add-ons in the folder can
  be chosen along with it. A game whose program only starts from a disc needs a package that replaces the program.
- Remote Play is smoother: short stops of the PS3's Wi-Fi are hidden, and a tap on a button is answered at once. A network
  cable to the PS3 should make it better still.
- A game and its installed updates are one card in Games, with the picture and version that play and the size of all of it.
  The updates are on the game's page, and you choose whether they are deleted with the game.
- Start and close games on the PS3 from the app. Home shows what is running.
- Make a disc image of a disc game's folder, for games that only start from a disc.
- Send disc images of PS3, PS2 and PS1 games. PS3Upload finds out what each one is, puts it into the right folder, shows its
  title and picture, and says when one is still encrypted. Put one into the PS3's drive or take it out with one press.
- Send `.zip` and `.7z` files: they are unpacked on your computer first, and what is in them is sent the right way.
- Get a file from a link and send it on. Drives and network folders of your computer are one click away.
- Updates also work where GitHub cannot be reached: the app gets them from SourceForge by itself, and only takes files with
  our signature. Tried on a Mac with a copy of the files on the same computer, not on Windows or Linux.
- **Start and play here** on a game's page opens Remote Play and starts the game in it, without the PS3's menu.
- While a game starts in Remote Play, PS3Upload says so, and that the picture comes back, in place of "The connection broke".
- Run your own plugins (`.sprx`) on the PS3: choose or drop a file, see which one was started last, stop it, and run those
  you used before again. Plugins is under Diagnostics.
- Keep PS3Upload running in the menu bar (Mac) or the system tray (Windows, Linux) when its window is closed: turn it on in
  Settings. Transfers go on. Tried on a Mac, not on Windows or Linux.
- Play with the picture of a capture device, for those who have one. Not tried with a PS3 yet.
- Find files on the whole drive by name, see which folders take the most room, measure the connection, and back up all saves, photos,
  videos and music into one folder.
- A game's page shows its trophies: how many were earned, and which are missing.
- At a time of day PS3Upload can go on with paused transfers, back up saves, or turn the PS3 off.
- The start button on a game's picture asks whether to play here or on the TV. When a game runs already, Remote Play says so and can
  close it and start it again here.
- "Does it not start?" on a game's page looks for what is wrong: a missing or damaged program, an encrypted or incomplete disc image,
  system software that is too old, or no room. And one button looks for updates of all games.
- Your phone as the controller: scan a code, allow the phone, and play on the computer's screen. Nothing to install.
- Controls of its own for each game, macros (one key presses several buttons in order), steps that show how to set up Play, and a
  picture that floats over other windows where the browser can do that.
- Beside the picture in Play: what runs and how warm it gets, close the game, start another one, choose the cooling, and save
  pictures and clips, also on a phone. Instant replay keeps the last half minute at hand. After Play ended, one press tries again.
- Remote Play plays the sound of games that were not made for it, and their smaller picture.
- Health says whether the PS3 is too warm, too full, has a wrong clock or an empty battery, with a button for what helps.
- Look at the photos and videos on the PS3, and copy them to your computer.
- Every game has a page of its own: pictures, version, size, saves and data. There you can also look for updates on Sony's
  server and install them.
- See the games and saves on the PS3; back saves up and put them back. The save that was there is kept.
- Files: drives and folders say what they are, with search, sort and choosing all. Home shows your newest games, ready to start.
- Choosing a folder or files: the places and folders you use at the side, search, sort, new folders, and the way to a folder to
  click on.
- Every save shows when it was backed up, and an older state goes back with a few presses, also of a save that was deleted.
- Backups of saves by themselves, turned on with one press: PS3Upload looks now and then, copies the saves that changed, and keeps the newest 10 of
  each, also when the PS3 lost its clock and says that it is 2005.
- See what takes the room on the PS3, and clean up what is not needed any more.
- Every file is checked as it arrives, and again on the PS3's drive if you ask. After a power cut or a broken connection
  a transfer goes on from the last part that is right.
- Copy or move files and games on the PS3 itself, for example to a USB drive: that does not go over the network. Before
  an original is deleted, the copy is compared with it. Select several files at once.
- See how much room each game takes, and put the largest or newest first.
- Browse the PS3's drives, see temperatures and free space, restart the PS3 or turn it off.
- Cooling: let the PS3 look after its fan itself, choose Smart (quiet while the PS3 is cool, faster as soon as it gets warm;
  quiet, balanced or cool), or keep the PS3 below 60, 65, 70 or 75 degrees. Your choice stays after a restart, so
  PS3Upload then starts with the PS3. Needs custom firmware with a recent Cobra. Smart was tried for a minute in the menu of a
  real PS3, and over a restart.
- The PS3's clock: Health compares the time the PS3 shows with yours, also with another time zone. Set it with one press, or
  let PS3Upload keep it right. A PS3 with an empty battery can ask the network for the time by itself after a power cut,
  without a computer; that was not tried on a real PS3 yet. After a restart the PS3 can go back to its old time: set it once in
  the PS3's own Settings > Date and Time Settings, or let PS3Upload keep it right.
- Control the PS3 from the computer and see its menu here.
- Or play through the PS3's own Remote Play, with sound: pair this computer once on the Play page (the PS3 restarts),
  then one press opens Remote Play on the PS3, and Stop closes it. Volume, full screen and saving a picture are on the
  picture. Tried in the PS3's menu only, not in games.
- Remote Play shows the whole screen of the PS3's menu, with nothing cut off, at 60 pictures a second, or 120 on a screen that can show
  them: PS3Upload draws its own between those of the PS3 (**Smooth motion**).
- **Upscaling** draws letters, icons and edges anew for a large screen. **Compare** shows the PS3's own picture beside it.
- The game goes on while you look at another page of PS3Upload, in a small window in the corner; a tap brings you back.
- Play records clips with sound, shows its numbers (pictures, network, sound), fills or stretches the picture, and its settings
  are in one place beside it. A connection that breaks is made again by itself.
- The sound does not crackle when the page is busy, and does not stay behind the picture.
- Remote Play also works in a browser that opens PS3Upload from a server in your home (Docker), at a plain http address.
- Play your way: choose the keys yourself, also for both sticks; swap buttons; let buttons fire rapidly; use the mouse as the
  right stick; and set dead zones for a stick that moves by itself. Controllers that the browser does not know are
  recognized, or you set them up by pressing one button after the other. Tried with made-up controllers only so far.
- The controller on the screen can be small, medium or large, fainter, always there or never, and you can move its buttons.
  A thumb rolls over the D-pad, and the left stick can be wherever your thumb lands.
- On the keyboard W, A, S and D are the left stick, and Shift and Tab reach Stop and the other buttons over the picture. What you
  type into the search does not go to the PS3.
- Remote Play has a short pause about every half a minute. It comes when nobody presses anything, if it can, and goes over softly.
- A clear picture on a large screen: PS3Upload draws letters, icons and edges anew in a higher resolution, on your device.
  **Picture** on top of it has Smart, Sharp and Original, sharpness, brightness, contrast and colour.
- The menu's picture shows the whole screen, and gets as sharp as on the TV when the menu stands still for some seconds.
- Drop packages, files or a game folder on the window to send them.
- Search with ⌘K or Ctrl K, a bell that keeps what was done or went wrong, and your games with large pictures.
- AI assistants can work with your PS3 through PS3Upload: games, files, installs, saves, updates, fan, power and more. **MCP &
  API** adds PS3Upload to Claude Code, Codex or OpenCode with one press, and has the lines to copy for others. It shows every
  tool, says which ones can lose something, and lists what assistants did. One switch lets them only look. Not tried
  with a real PS3 yet.
- For your own scripts, **MCP & API** has every address of the engine with an example, and you can try many of them there.
- On a computer PS3Upload updates itself when you press the button in Help.
- PS3Upload can start with the PS3, and turns that off by itself when a start goes wrong.
- In 21 languages, as set on your device or in Settings. The most common messages from the PS3 and the engine
  are in your language too, rare ones are in English. No native speaker has checked the translations yet: tell us what
  reads wrong.
- Runs on Windows, macOS, Linux (also on ARM), Android, iPhone and iPad, and in a browser from a home server (Docker).
- On a phone, other apps cannot reach your PS3 through PS3Upload.
- Works with custom firmware (Cobra) and PS3HEN. webMAN MOD is not needed.
