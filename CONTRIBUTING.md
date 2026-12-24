# Contributing to PS3Upload

Contributions come in through the usual **fork + pull request** flow: the repository doesn't
grant direct push access, so everyone proposes changes the same way.

## What gets worked on

PS3Upload focuses on bug fixes and on improvements that help many users. Requests and pull
requests that only fit one setup, one game or a rare workflow may be declined, even when they're
good ideas, so that time goes where it helps the most people. For a larger change, open an issue
first so we can agree it fits before you spend time on it.

## How to contribute

1. Fork the repo and branch off `main`.
2. Keep the change focused: one logical change per pull request.
3. Run the checks below until they pass.
4. Open a pull request against `phantomptr/ps3upload:main` and fill in the template.

Every pull request is gated by CI (the **`PR gate`** check) and reviewed by the code owner before
it can merge. Pull requests are squash-merged, so your branch becomes one commit on `main`.
Reviewers go by [.github/CODE_REVIEW_CHECKLIST.md](.github/CODE_REVIEW_CHECKLIST.md).

## Dev setup and checks

```bash
make run                   # the app in your browser, at http://127.0.0.1:19510
make demo                  # a pretend PS3 to try it with
make check                 # engine fmt/clippy/tests, client typecheck/tests
make -C ps3 test           # our PS3 programs, on this computer (needs Python and a C compiler)
make security              # cargo audit, cargo deny, npm audit, pinned actions, gitleaks
scripts/install-ps3-sdk.sh # then make -C ps3 builds PS3Upload.pkg
```

## Guidelines

- Match the surrounding code's style, naming and comment density.
- Anything that talks to a real PS3 can't be checked in CI: say in the pull request how you tested
  it on hardware, or that you didn't.
- Strings the user sees go in `client/src/strings.ts`. Plain user language.
- The engine API has no password and listens on 127.0.0.1 by default: keep it that way.
- Read [docs/LOADERS.md](docs/LOADERS.md) before changing `ps3/`: those programs run inside the
  PS3's menu, and a mistake there freezes it.
- By contributing, you agree your work is licensed under the [GPLv3](LICENSE).

## Questions

The [UndefinedLab Discord](https://discord.gg/fzK3xddtrM), or a
[GitHub issue](https://github.com/phantomptr/ps3upload/issues).
