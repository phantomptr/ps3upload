# Releasing PS3Upload

`VERSION` is the one source of the version. Release notes come from `CHANGELOG.md`. Only the owner decides to release.

1. **Dry run.** `gh workflow run publish.yml` builds every file and starts each desktop app once. Publishes nothing.
2. **Try it on a PS3** with those files. Say in the notes what was not tested.
3. **Version.** Write it into `VERSION`, run `python3 scripts/update-version.py`, rename `## Unreleased` in
   `CHANGELOG.md` to `## X.Y.Z`, commit, push, and wait for CI.
4. **Tag.** `git tag vX.Y.Z && git push origin vX.Y.Z`. A pushed tag cannot be moved or deleted. `publish.yml` makes a
   **pre-release** with all files, `SHA256SUMS` and a signed record of the build; `docker-engine.yml` pushes the image
   as `:X.Y.Z`.
5. **Promote** after a last look: `gh release edit vX.Y.Z --prerelease=false --latest`. That also moves the image's
   `:latest`. The app tells people about promoted releases only.

The programs for the PS3 have versions of their own (`VERSION` in each `ps3/*/source/main.c`).

## Before the first release (owner)

- **Android's signing key.** Without it a release has no Android app. Make it once, and keep the file and the password
  safe: an app signed with another key cannot update an installed one.

  ```bash
  keytool -genkeypair -v -keystore ~/ps3upload-android.jks -alias ps3upload -keyalg RSA -keysize 4096 -validity 10000
  /usr/bin/base64 -i ~/ps3upload-android.jks | tr -d '\r\n' | gh secret set ANDROID_KEYSTORE_BASE64 -R phantomptr/ps3upload
  gh secret set ANDROID_KEYSTORE_PASSWORD -R phantomptr/ps3upload
  gh secret set ANDROID_KEY_ALIAS -R phantomptr/ps3upload --body ps3upload
  gh secret set ANDROID_KEY_PASSWORD -R phantomptr/ps3upload
  ```
- **The Docker image** is private after its first push: GitHub > Packages > ps3upload-engine-webui > Package settings >
  Change visibility.
