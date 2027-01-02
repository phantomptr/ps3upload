/* PS3Upload's loader: a plugin of the XMB that waits on TCP 9021 for another plugin (a signed
 * .sprx), starts it, and says how that went. Like the ELF loader on newer consoles.
 *
 * One connection carries one plugin: the file's bytes, then the answer, one line:
 *     OK slot 6
 *     ERROR <what went wrong>
 * There is no header of our own: `nc <ps3> 9021 < plugin.sprx` works too. The file says itself how
 * long it is, so one that was cut off is never started.
 *
 * TCP 9141 says who this is ("PS3Upload loader 0.0.1") and hangs up. PS3Upload looks for the PS3
 * there, because 9021 must not be tried on a network with other consoles: their loaders take any
 * connection for something to run.
 *
 * A plugin sent before by this loader is stopped first. Only computers with a private (home
 * network) address are answered. */
#include <stdio.h>
#include <string.h>
#include <net/net.h>
#include <net/poll.h>
#include <net/socket.h>
#include <netinet/in.h>
#include <sys/file.h>
#include <sys/moduleexport.h>
#include <sys/systime.h>
#include <vsh/plugin.h>
#include <vsh/vsh.h>

#include "accept.h"
#include "boot.h"
#include "cobra.h"
#include "menu.h"
#include "same.h"

SYS_MODULE_INFO(ps3upload_loader, 0, 0, 1);
SYS_MODULE_START(loader_start);
SYS_MODULE_STOP(loader_stop);

#define VERSION "0.0.10"
#define PORT 9021
#define NAME_PORT 9141
#define DIR "/dev_hdd0/tmp/ps3upload"
#define PAYLOAD DIR "/payload.sprx"
#define LOG DIR "/loader.log"
/* There while a start is not known to be good. Found at the next one, the last start went wrong. */
#define STARTING DIR "/starting"
#ifndef GOOD_AFTER_MS /* the tests do not wait that long */
#define GOOD_AFTER_MS 120000
#endif
#ifndef KEPT_AFTER_MS /* so long the menu has been quiet when the kept helper starts */
#define KEPT_AFTER_MS 8000
#endif
/* There from the moment a bad start ended our starting with the PS3 until somebody was told. */
#define TURNED_OFF DIR "/turned-off"
#define LARGEST (16u * 1024 * 1024)
/* A sender that says nothing for this long is gone. */
#define SILENCE_MS 15000
#define STEP_MS 250

#define SCE_HEADER 0x40
#define ELF_TYPE_PRX 0xFFA4

static const char NAME[] = "PS3Upload loader " VERSION "\n";
static vsh_plugin_thread worker;
static u8 buffer[BOOT_SIZE] __attribute__((aligned(16)));

static int pause_ms(vsh_plugin_thread *t, u32 ms)
{
	for (; ms > 0 && !vshPluginShouldStop(t); ms -= ms < STEP_MS ? ms : STEP_MS)
		sysUsleep((ms < STEP_MS ? ms : STEP_MS) * 1000);
	return !vshPluginShouldStop(t);
}

/* One line in the log, on the drive before this returns: it must survive a crash right after. */
static void note(const char *text)
{
	s32 fd;
	u64 wrote;

	if (sysLv2FsOpen(LOG, SYS_O_WRONLY | SYS_O_CREAT | SYS_O_APPEND, &fd, 0666, NULL, 0) != 0)
		return;
	sysLv2FsWrite(fd, text, strlen(text), &wrote);
	sysLv2FsWrite(fd, "\n", 1, &wrote);
	sysLv2FsFsync(fd);
	sysLv2FsClose(fd);
}

static void answer(s32 client, const char *text)
{
	char line[160];
	int n = snprintf(line, sizeof(line), "%s\n", text);

	note(text);
	if (n > (int)sizeof(line) - 1)
		n = sizeof(line) - 1;
	netSend(client, line, n, 0);
}

/* Waits until `s` can be read: 1; 0 after `ms`; -1 when the plugin must stop or the socket broke. */
static int readable(vsh_plugin_thread *t, s32 s, u32 ms)
{
	u32 waited;

	for (waited = 0; waited < ms; waited += STEP_MS) {
		struct pollfd p = { .fd = s, .events = POLLIN, .revents = 0 };
		s32 n;

		if (vshPluginShouldStop(t))
			return -1;
		n = netPoll(&p, 1, STEP_MS);
		if (n < 0)
			return -1;
		if (n > 0)
			return 1; /* also an end or an error: the read after this says which */
	}
	return 0;
}

static u64 be64(const u8 *p)
{
	u64 v = 0;
	int i;

	for (i = 0; i < 8; i++)
		v = v << 8 | p[i];
	return v;
}

/* 10/8, 172.16/12, 192.168/16, 169.254/16 and this console itself. */
static int is_private(u32 ip)
{
	return ip >> 24 == 10 || ip >> 20 == 0xAC1 || ip >> 16 == 0xC0A8 || ip >> 16 == 0xA9FE || ip >> 24 == 127;
}

/* The length a file must have, from its header; 0 with a reason when it is not a plugin. */
static u32 length_of(const u8 *head, u32 have, const char **why)
{
	u64 header, elf, at;

	*why = "this is not a signed PS3 file (.sprx)";
	if (have < SCE_HEADER || memcmp(head, "SCE\0", 4) != 0)
		return 0;
	header = be64(head + 0x10);
	elf = be64(head + 0x18);
	at = be64(head + 0x30);
	if (header < 0x230 || header > 0x10000 || at > have - 20 || memcmp(head + at, "\x7f" "ELF", 4) != 0)
		return 0;
	*why = "this is a program (SELF), and only plugins (.sprx) can run in the background";
	if ((head[at + 16] << 8 | head[at + 17]) != ELF_TYPE_PRX)
		return 0;
	*why = "this file is too large";
	if (elf > LARGEST || header + elf > LARGEST)
		return 0;
	return header + elf;
}

/* Takes the file. NULL when it is complete on the drive, or what went wrong. */
static const char *receive(vsh_plugin_thread *t, s32 client)
{
	const char *why = "the connection ended before the file did";
	u32 got = 0, need = 0, head = 0;
	s32 fd;

	/* Enough for the headers first; they may come in pieces. */
	while (head < 512) {
		s32 n = readable(t, client, SILENCE_MS) == 1 ? netRecv(client, buffer + head, sizeof(buffer) - head, 0) : 0;
		if (n <= 0)
			break;
		head += n;
	}
	need = length_of(buffer, head, &why);
	if (need == 0)
		return why;
	if (sysLv2FsOpen(PAYLOAD ".new", SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &fd, 0666, NULL, 0) != 0)
		return "the file could not be written to the internal drive";
	for (;;) {
		u32 part = head < need - got ? head : need - got;
		u64 wrote = 0;

		if (sysLv2FsWrite(fd, buffer, part, &wrote) != 0 || wrote != part) {
			why = "the file could not be written to the internal drive";
			break;
		}
		got += part;
		if (got == need) {
			why = NULL;
			break;
		}
		if (readable(t, client, SILENCE_MS) != 1) {
			why = "the sender went silent";
			break;
		}
		s32 n = netRecv(client, buffer, sizeof(buffer), 0);
		if (n <= 0) {
			why = "the connection ended before the file did";
			break;
		}
		head = n;
	}
	if (sysLv2FsClose(fd) != 0 && !why)
		why = "the file could not be written to the internal drive";
	return why;
}

static void serve(vsh_plugin_thread *t, s32 client)
{
	char text[128];
	const char *why;
	u32 slot;
	s32 r = 0;

	/* All of the file first. Whoever only knocks here, or whose connection breaks, stops nothing. */
	why = receive(t, client);
	if (why) {
		sysLv2FsUnlink(PAYLOAD ".new");
		snprintf(text, sizeof(text), "ERROR %s", why);
		answer(client, text);
		return;
	}
	slot = cobra_find_plugin(PAYLOAD);
	if (slot) {
		r = cobra_unload_plugin(slot);
		if (r != 0) {
			sysLv2FsUnlink(PAYLOAD ".new");
			snprintf(text, sizeof(text), "ERROR the plugin sent before does not stop (0x%08x), restart the PS3", (u32)r);
			answer(client, text);
			return;
		}
		note("stopped the plugin sent before");
	}
	sysLv2FsUnlink(PAYLOAD);
	if (sysLv2FsRename(PAYLOAD ".new", PAYLOAD) != 0) {
		answer(client, "ERROR the file could not be written to the internal drive");
		return;
	}
	note("starting a plugin");
	slot = cobra_load_into_free_slot(PAYLOAD, &r);
	if (slot)
		snprintf(text, sizeof(text), "OK slot %u", slot);
	else if (r == COBRA_SLOT_TAKEN)
		snprintf(text, sizeof(text), "ERROR all six plugin slots are taken");
	else
		snprintf(text, sizeof(text), "ERROR the PS3 did not start it (0x%08x)", (u32)r);
	answer(client, text);
}

/* Starts the helper that is kept for a PS3 without a computer, as if it had just been sent. */
static void start_kept(void)
{
	const char *why;
	u64 got = 0, wrote = 0;
	u32 need, have = 0;
	s32 from, to, r;

	if (cobra_find_plugin(PAYLOAD) || sysLv2FsOpen(KEPT, SYS_O_RDONLY, &from, 0, NULL, 0) != 0)
		return; /* one runs already, or there is none */
	r = sysLv2FsRead(from, buffer, sizeof(buffer), &got);
	need = r == 0 ? length_of(buffer, got, &why) : 0;
	if (!need || sysLv2FsOpen(PAYLOAD, SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &to, 0666, NULL, 0) != 0) {
		sysLv2FsClose(from);
		return;
	}
	while (r == 0 && got > 0) {
		r = sysLv2FsWrite(to, buffer, got, &wrote);
		if (r != 0 || wrote != got) {
			r = -1;
			break;
		}
		have += got;
		got = 0;
		r = sysLv2FsRead(from, buffer, sizeof(buffer), &got);
	}
	sysLv2FsClose(from);
	if (sysLv2FsClose(to) != 0 || r != 0 || have < need) {
		sysLv2FsUnlink(PAYLOAD);
		note("the kept helper is not whole");
		return;
	}
	note("starting the kept helper");
	note(cobra_load_into_free_slot(PAYLOAD, &r) ? "it runs" : "the PS3 did not start it");
}

/* Hangs up. What is still coming is read first: closing on it would reset the connection, and the
 * sender would lose the answer. */
static void hang_up(vsh_plugin_thread *t, s32 client)
{
	u32 rest = LARGEST;

	netShutdown(client, SHUT_WR);
	while (rest > 0 && readable(t, client, 2000) == 1) {
		s32 n = netRecv(client, buffer, sizeof(buffer), 0);
		if (n <= 0)
			break;
		rest -= (u32)n < rest ? (u32)n : rest;
	}
	netClose(client);
}

static void make_file(const char *path)
{
	s32 fd;

	if (sysLv2FsOpen(path, SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &fd, 0666, NULL, 0) == 0) {
		sysLv2FsFsync(fd);
		sysLv2FsClose(fd);
	}
}

/* The XMB's own main part is there: before that it is still starting, and after a freeze at the start it
 * never comes. */
static int xmb_is_up(void)
{
	return vshmain_get_running_mode() == VSH_RUNNING_XMB && paf_view_find("explore_plugin") != 0;
}

/* A plugin in the PS3's list starts at every boot, so one of ours that freezes the XMB would do so every
 * time. When the last start was never known to be good, our line is taken out of the list and this one ends
 * here, before anything that may have gone wrong: the PS3 starts without us, until the app is opened.
 *
 * It cannot see everything: an XMB that freezes later than GOOD_AFTER_MS counts as good. Then the PS3's
 * recovery menu helps, which starts no plugins. */
static int last_start_was_bad(void)
{
	sysFSStat st;

	if (sysLv2FsStat(STARTING, &st) == 0 && boot_get((char *)buffer, sizeof(buffer)) != 0) {
		int out = boot_out((char *)buffer, sizeof(buffer));

		note(out == 0 ? "the last start went wrong: the loader no longer starts with the PS3"
			      : "the last start went wrong, and the list of plugins cannot be changed");
		make_file(TURNED_OFF);
		sysLv2FsUnlink(STARTING);
		return 1;
	}
	/* The menu is there already: the app or our helper started this one, so it is no start of the PS3. Somebody who restarts
	 * the PS3 within the next two minutes did not see it freeze.
	 * The mark comes first: looking at the menu is one of the things that could go wrong. */
	make_file(STARTING);
	if (xmb_is_up())
		sysLv2FsUnlink(STARTING);
	return 0;
}

/* This start turns out good when it lasted and the XMB is there, or a game that somebody started from it. */
static void lasted(u32 ms)
{
	static u32 alive;

	/* Known to be good: the menu is not looked at any more. It was, four times a second, also while it came back after a game. */
	if (alive == 0xFFFFFFFF)
		return;
	if (alive >= GOOD_AFTER_MS && (xmb_is_up() || vshmain_get_running_mode() == VSH_RUNNING_GAME)) {
		sysLv2FsUnlink(STARTING);
		alive = 0xFFFFFFFF;
	} else if (alive < GOOD_AFTER_MS)
		alive += ms;
}

static s32 open_port(u16 port)
{
	struct sockaddr_in a;
	s32 s, on = 1;

	s = netSocket(AF_INET, SOCK_STREAM, 0);
	if (s < 0)
		return s;
	netSetSockOpt(s, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on));
	memset(&a, 0, sizeof(a));
	a.sin_len = sizeof(a);
	a.sin_family = AF_INET;
	a.sin_port = htons(port);
	a.sin_addr.s_addr = htonl(INADDR_ANY);
	if (netBind(s, (struct sockaddr *)&a, sizeof(a)) < 0 || netListen(s, 2) < 0) {
		netClose(s);
		return -1;
	}
	return s;
}

/* Waits for a connection on either port and takes it: 1 for the first, 2 for the second, 0 when
 * nobody came for a while or hung up already, -1 when a port broke or the plugin must stop. */
static int next_client(vsh_plugin_thread *t, const s32 ports[2], s32 *client, struct sockaddr_in *from)
{
	struct pollfd p[2] = { { .fd = ports[0], .events = POLLIN, .revents = 0 }, { .fd = ports[1], .events = POLLIN, .revents = 0 } };
	s32 n;
	int i;

	if (vshPluginShouldStop(t))
		return -1;
	n = netPoll(p, 2, STEP_MS);
	if (n <= 0)
		return n;
	i = p[0].revents ? 0 : 1;
	*client = take_client(ports[i], from);
	return *client == NOBODY ? 0 : *client < 0 ? -1 : i + 1;
}

static void serve_all(vsh_plugin_thread *t)
{
	s32 ports[2] = { -1, -1 };
	sysFSStat st;
	int told = 0, kept = 0, i;
	u32 quiet = 0;

	/* Started by our app, the XMB is not back yet; at boot it is still coming up. */
	for (i = 0; i < 120 && !xmb_is_up(); i++)
		if (!pause_ms(t, 500))
			return;
	if (!pause_ms(t, 5000))
		return;

	while (!vshPluginShouldStop(t)) {
		struct sockaddr_in from;
		s32 client;
		int which;

		if (ports[0] < 0) {
			ports[0] = open_port(PORT);
			ports[1] = ports[0] < 0 ? -1 : open_port(NAME_PORT);
			if (ports[1] < 0) { /* no network yet */
				if (ports[0] >= 0)
					netClose(ports[0]);
				ports[0] = -1;
				pause_ms(t, 3000);
				lasted(3000);
				continue;
			}
			note("waiting on port 9021");
		}
		if (told && sysLv2FsUnlink(AGAIN) == 0) {
			told = 0;
			pause_ms(t, 5000); /* the app is on its way out */
		}
		if (!told && menu_is_calm()) {
			int off = sysLv2FsStat(TURNED_OFF, &st) == 0;

			vshNotify(off ? "PS3Upload is ready. Its last start with the PS3 went wrong, so that is off now."
				      : "PS3Upload is ready. Connect from your computer.");
			sysLv2FsUnlink(TURNED_OFF);
			told = 1;
		}
		/* Once, when the menu has been quiet for a while. */
		if (told && !kept) {
			quiet = menu_is_calm() ? quiet + STEP_MS : 0;
			if (quiet >= KEPT_AFTER_MS) {
				kept = 1;
				start_kept();
			}
		}
		which = next_client(t, ports, &client, &from);
		lasted(STEP_MS);
		if (which == 0)
			continue;
		if (which < 0) { /* the network went away: open the ports again */
			netClose(ports[0]);
			netClose(ports[1]);
			ports[0] = ports[1] = -1;
			pause_ms(t, 1000);
			continue;
		}
		if (!is_private(ntohl(from.sin_addr.s_addr))) {
			netClose(client);
			continue;
		}
		if (which == 1)
			serve(t, client);
		else
			netSend(client, NAME, sizeof(NAME) - 1, 0);
		hang_up(t, client);
	}
	if (ports[0] >= 0) {
		netClose(ports[0]);
		netClose(ports[1]);
	}
}

/* Before anything that lasts: a restart leaves the fan at the speed that it had, with nobody to change it (seen on a PS3,
 * 2026-12-27). Only when it was us who had it; the helper takes it again when it is needed. When the menu is there, this is
 * no start of the PS3, and somebody may look after it. */
static void fan_back(void)
{
	sysFSStat st;
	u8 mode = 0, speed = 0;

	if (sysLv2FsStat(FAN_FILE, &st) != 0 || xmb_is_up() || fan_read(&mode, &speed) != 0 || mode != 2)
		return;
	cobra_fan(1);
	note("the fan is the PS3's again");
}

static void run(vsh_plugin_thread *t)
{
	loader_file me;
	int bad;

	sysLv2FsMkdir(DIR, 0777);
	sysLv2FsUnlink(RUNNING); /* of the time before */
	note("loader " VERSION " started");
	bad = last_start_was_bad();
	fan_back();
	if (bad)
		return;
	if (loader_file_now(&me) == 0)
		write_whole(RUNNING, &me, sizeof(me));
	serve_all(t);
	sysLv2FsUnlink(RUNNING);
	sysLv2FsUnlink(STARTING); /* stopped in good order */
	note("loader stopped");
}

int loader_start(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	/* On Cobra's own thread, with a 4 KiB stack: start ours and return. */
	vshPluginThreadStart(&worker, run, 1000, 0x4000, "ps3upload_loader");
	return SYS_PRX_RESIDENT;
}

int loader_stop(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	vshPluginThreadStop(&worker);
	return SYS_PRX_STOP_OK;
}
