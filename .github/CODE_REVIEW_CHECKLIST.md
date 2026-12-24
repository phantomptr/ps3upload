# Code Review Checklist

Use this checklist when reviewing pull requests or your own changes.

## Code
- [ ] Matches the surrounding code's style, naming and comment density
- [ ] One logical change; unrelated cleanups are in their own pull request
- [ ] Errors are handled and say what to do, in plain words
- [ ] No memory leaks or unchecked lengths (our C in `ps3/`: a crash there freezes the PS3)
- [ ] No security problems: the engine API has no password and binds to 127.0.0.1 by default;
      nothing new listens on the network or trusts a value a web page or the PS3 can send
- [ ] Every path that changes something on the PS3 goes through `paths::check_change` or
      `paths::check_remove`
- [ ] Never reads or logs console IDs
- [ ] Ports stay PS3Upload's own: engine 19510; on the PS3 9021 and 9141 (loader), 9140 (helper),
      9142 (controller)

## Behaviour
- [ ] Works as described, including edge cases (a PS3 that goes away, a full drive, a cancel)
- [ ] No regression in existing features
- [ ] A changed program in `ps3/` has a raised `VERSION`: only a newer one replaces what runs

## Strings
- [ ] Every new user-visible string is in `client/src/strings.ts`
- [ ] Plain user language; anything not tried on a PS3 says so ("Not tested on a PS3 yet")

## Documentation
- [ ] **README.md**: features, usage
- [ ] **docs/WEBMAN.md**, **docs/LOADERS.md**: something new learned about how the PS3 behaves
- [ ] **RELEASING.md**: the release workflows changed
- [ ] **CHANGELOG.md**: a line for anything a user notices

## Testing
- [ ] `make check` passes, and `make -C ps3 test` for a change to `ps3/`
- [ ] Tested on a real PS3, or the pull request says it was not

## Git
- [ ] Commit messages say what changed for the user; "For #N" to point at an issue
- [ ] No unneeded files committed (build output, logs, secrets)

## Before merging
- [ ] `PR gate` passed
- [ ] Documentation matches the code
