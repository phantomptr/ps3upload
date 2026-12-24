# Security Policy

## Supported versions

Only the **latest release** gets fixes. Please check the problem on the newest
[release](https://github.com/phantomptr/ps3upload/releases) before reporting.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately with GitHub's
**[Report a vulnerability](https://github.com/phantomptr/ps3upload/security/advisories/new)**
button (Security tab › Report a vulnerability). Only you and the maintainer can see it.

If you can't use that, ask the maintainer for a private channel on the
[UndefinedLab Discord](https://discord.gg/fzK3xddtrM). Don't post details in public.

Please include:

- what the problem is and what an attacker could do with it,
- how to reproduce it (steps or a proof of concept),
- the version and the system (Windows, macOS, Linux, Android, iPhone, Docker).

**What happens next.** You get an answer within 7 days. This is a free project kept by one
person, so a fix takes as long as it takes, but security reports come first. A fix goes out in
the next release, its notes say what was fixed, and you are credited if you want to be. Please
give us 90 days, or until the fix is released if that is sooner, before you talk about it in
public.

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
