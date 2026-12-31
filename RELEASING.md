# Releasing PS3Upload

`VERSION` is the one source of the version. Release notes come from `CHANGELOG.md`. Only the owner decides to release.

1. **Dry run.** `gh workflow run publish.yml` builds every file, starts each desktop app once and packs the release (`release`
   on the run's page) without publishing anything.
2. **Try it on a PS3** with those files. Say in the notes what was not tested. This is the last look: there are no pre-releases
   (owner, 2026-12-31), and step 3 goes to everybody.
3. **Start it,** with the owner's yes. The notes stand under `## Unreleased` in `CHANGELOG.md`, on main:

   ```bash
   gh workflow run release-tag.yml -f version=X.Y.Z
   ```

   It stops when the version is not new, the notes are missing or `ci` has not passed. Then it writes the version,
   tags that commit and starts `publish.yml` and `docker-engine.yml`. A pushed tag cannot be moved or deleted. The
   result is the **latest release** with all files, `SHA256SUMS`, the iPhone source and a signed record of the build, and
   the image as `:X.Y.Z` and `:latest`. Installed apps offer it from then on.
4. **Check it** right after: `scripts/release/verify-release.sh vX.Y.Z`. A fault found now means a new version.

The programs for the PS3 have versions of their own (`VERSION` in each `ps3/*/source/main.c`).

## After a release

The commit with the version is on the tag only. The next change on main catches up: write the version into `VERSION`,
run `python3 scripts/update-version.py`, rename `## Unreleased` in `CHANGELOG.md` to `## X.Y.Z`, and start a new
`## Unreleased` above it. `release-tag` refuses the next version until then.

## How installed apps update

Help shows a newer release, and **Install version** puts it in the app's place: on a Mac, on Windows when it was
installed with the setup, and on Linux as an AppImage, `.deb` or `.rpm`. The app reads `latest.json` from the latest
release and takes a file only when it was signed with our key for exactly that version (`client/src-tauri/src/update.rs`).
Phones, Docker and copies that run without installing are updated by hand.

**From SourceForge when GitHub cannot be reached.** A job of phantomptr/phantomptr copies every release to
https://sourceforge.net/projects/phantomptr/files/PS3Upload/ within half an hour: all files into a folder of the version, then
`latest.json.sig` and `latest.json` beside those folders. The app asks there when GitHub gives no list, or when its download
breaks off or gets less than 20 KB a second (`update.rs`, and `newest.rs` in the engine). It believes that list only with our
signature: `collect.sh` makes `latest.json.sig` with the key for updates and stops when the app would refuse it. So the names
of the files, and `latest.json` itself, cannot change after the first release.

## When something fails

- **ci failed because GitHub had no machine:** `ci-runner-retry.yml` starts those jobs again, up to twice.
- **publish failed after the tag:** `gh run rerun <run> --failed`. For an error in the code, fix it and take the next
  version.
- **The virus scan found something:** do not publish. Find out which file and why first.

## Before the first release (owner)

- **The signing keys.** Once, on the owner's Mac:

  ```bash
  scripts/release/make-signing-keys.sh
  ```

  It makes a certificate for the Mac app, a key for the Android app and one for updates, and gives them to GitHub.
  The files are in `~/ps3upload-signing` and their passwords in Keychain Access ("PS3Upload ... signing"): put them into
  a password manager. The public half of the key for updates is written into `client/src-tauri/tauri.conf.json`:
  commit it. Without the Android key a release has no Android app, and an app signed with another key cannot update an
  installed one. Without the key for updates there is no release. Without the Mac certificate macOS asks for its
  permissions again after every update. Neither removes the warning at the first start; that would need paid accounts at Apple and Microsoft.

  To set them again from the saved files:

  ```bash
  /usr/bin/base64 -i ~/ps3upload-signing/mac.p12 | tr -d '\r\n' | gh secret set MACOS_SIGNING_P12_BASE64 -R phantomptr/ps3upload
  gh secret set MACOS_SIGNING_P12_PASSWORD -R phantomptr/ps3upload
  /usr/bin/base64 -i ~/ps3upload-signing/android.jks | tr -d '\r\n' | gh secret set ANDROID_KEYSTORE_BASE64 -R phantomptr/ps3upload
  gh secret set ANDROID_KEYSTORE_PASSWORD -R phantomptr/ps3upload
  gh secret set ANDROID_KEY_PASSWORD -R phantomptr/ps3upload # the same password
  gh secret set ANDROID_KEY_ALIAS -R phantomptr/ps3upload --body ps3upload
  gh secret set TAURI_SIGNING_PRIVATE_KEY -R phantomptr/ps3upload < ~/ps3upload-signing/updates.key
  gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R phantomptr/ps3upload
  ```
- **The release environment.** The jobs of `publish.yml` that sign (`desktop`, `android`, `collect`) run in the GitHub
  environment `release`, which only takes the branch `main` and tags `v*` (made 2026-12-30). From another branch they run in
  `release-trial`, which has no keys. It protects the keys only once they are in it: the owner puts the eight secrets above
  into `release` (the same commands with `--env release`), a build shows that the files are signed, and then the
  repository's secrets of the same names are deleted. Until then every workflow can read them. Planned for January 2027.
- **The Docker image** is private after its first push: GitHub > Packages > ps3upload-engine-webui > Package settings >
  Change visibility.
- **The website's address** is https://ps3upload.phantomptr.com: a CNAME record `ps3upload` at the domain's DNS points to
  `phantomptr.github.io`, and the name is set in the repository's Pages settings (done 2026-12-26).
