# Security Policy

## Supported versions

Only the **latest release** gets fixes. Please check the problem on the newest
[release](https://github.com/phantomptr/ps3upload/releases) before reporting.

## Report a security problem

**Please don't open a public issue, and don't post details on Discord.** Tell us privately on GitHub:

1. Open **[Report a vulnerability](https://github.com/phantomptr/ps3upload/security/advisories/new)** (you need a free
   GitHub account).
2. Say what the problem is and what somebody could do with it.
3. Say how to repeat it: the steps, or a small example.
4. Add your PS3Upload version and the system (Windows, macOS, Linux, Android, iPhone, Docker), and send it.

Only you and the maintainer can read it. **No GitHub account?** Write on the
[UndefinedLab Discord](https://discord.gg/fzK3xddtrM) only *that* you found a security problem, without any details, and
you get a private way to send them.

**What happens next.** You get an answer within 7 days. This is a free project kept by one person, so a fix takes as long
as it takes, but security reports come first. A fix goes out in the next release, its notes say what was fixed, and you
are credited if you want to be. Please give us 90 days, or until the fix is released if that is sooner, before you talk
about it in public.

| Private or a normal issue? | |
|---|---|
| Somebody could read, change or run something they should not | **Private**, as above |
| A website or a file makes PS3Upload do something you did not ask for | **Private** |
| Passwords or console IDs show up in a bug report file | **Private** |
| Not sure | **Private**: we make an issue of it if it is none |
| Something crashes, fails or looks wrong | [Issue](https://github.com/phantomptr/ps3upload/issues/new/choose) |

## Scope

PS3Upload talks to a jailbroken PS3 on your home network.

**The programs on the PS3.** The loader (ports 9021 and 9141), the helper (9140) and the controller
part (9142) have no password and no encryption. They answer only addresses of a home network, and
every device there can use them: read and change files, and run programs on the PS3. This is how
they are meant to work today, so use PS3Upload on a network you trust and never open these ports to
the internet. Ways to reach them from outside the home network, or to crash the PS3 through them,
are in scope.

**The engine.** It has no password, so by default it listens on 127.0.0.1:19510 only, and requests
from other websites are refused. A way past those checks is in scope.

Most in scope:

- the app and the engine,
- a web page or a file making PS3Upload do something its user did not ask for,
- the release pipeline and what it bundles.

Out of scope: what the above already allows on your own network, physical access to an unlocked
computer, and the security of the jailbreak.

## Not a security problem?

Legal questions, copyright or takedown requests: write to phantomptr@gmail.com or open an
[issue](https://github.com/phantomptr/ps3upload/issues) (keep private details out of public
issues). See [DISCLAIMER.md](DISCLAIMER.md).
