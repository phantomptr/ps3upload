/* PS3Upload's helper: a plugin of the XMB that the loader starts. It serves the PS3's drives and a few
 * commands on TCP 9140.
 *
 * It speaks the part of FTP that PS3Upload's client uses (engine/crates/ps3upload-core/src/ftp.rs), so
 * that one well-tested client serves both this and other servers. Where servers differ, it does the
 * safe thing:
 *   - an upload that breaks keeps what arrived, and is never deleted later
 *   - REST n means exactly n: the file is cut to n bytes, and is refused when it is shorter
 *   - "226" is only said when the file was closed without an error
 *   - what the PS3 needs to start cannot be changed (may_change)
 * Commands of our own: XINFO, XNOTE <text>, XPOWER restart|off, XPLAY start|stop (the plugin for the
 * controller, sent as PLAY before), XRUN start|stop (somebody's own plugin, sent as RUN before),
 * XBOOT on|off|ask (start the loader with the PS3), XFAN auto|60|65|70|75|quiet|balanced|cool (see common/fan.h), XCLOCK
 * ask|net|set <seconds since 1970>|auto on <minutes>|auto off (see helper_clock.h), XINSTALL <package on the PS3>,
 * XLOADER (when the loader's file was renewed, the new one takes its place), XSUM <from> <length> <file> (what the drive
 * gives, added up: see sum.h), XSIZE <folder> (bytes, files and folders in it), XFROM <file> and then XCOPY <at> <length>
 * <new file> (a piece of it, from the PS3 to the PS3). The answer to STOR has the sum of what was written.
 * XPART <n>: the next RETR sends at most so much. XGAME ask|close|disc|start <folder> and XDISC ask|out|<kind> <image>:
 * see games.h. */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <net/net.h>
#include <net/poll.h>
#include <net/socket.h>
#include <netinet/in.h>
#include <ppu-lv2.h>
#include <sys/file.h>
#include <sys/memory.h>
#include <sys/moduleexport.h>
#include <sys/systime.h>
#include <vsh/plugin.h>
#include <vsh/vsh.h>

#include "accept.h"
#include "boot.h"
#include "cobra.h"
#include "disc.h"
#include "menu.h"
#include "same.h"
#include "steady.h"
#include "sum.h"

#ifndef VERSION /* the tests build an old one */
#define VERSION "0.0.17"
#endif

SYS_MODULE_INFO(ps3upload_helper, 0, 0, 1);
SYS_MODULE_START(helper_start);
SYS_MODULE_STOP(helper_stop);

#define PORT 9140
#define SESSIONS 4
#define DATA_SIZE (256 * 1024)
#define PATH_SIZE 512
#define LINE_SIZE 1400 /* a path, and where the 99 tracks of a CD start */
#define STEP_MS 250
#define IDLE_MS (5 * 60 * 1000)
#define STALL_MS 30000
#define MAX_DEPTH 32
#define MODE_DIR 0040000
#define PLAY "/dev_hdd0/tmp/ps3upload/play.sprx"
#define RUN "/dev_hdd0/tmp/ps3upload/run.sprx"
/* As in BSD, where the PS3's network code comes from; the SDK does not have it. */
#ifndef TCP_NODELAY
#define TCP_NODELAY 1
#endif

typedef struct {
	vsh_plugin_thread thread; /* first: the thread gets a pointer to it */
	volatile s32 busy;        /* 0 free, 1 in use, 2 ended and not joined yet */
	s32 control, passive, data;
	u32 peer;                 /* only this computer may open the data connection */
	u64 rest, most;           /* of the next transfer: where it starts; how much, 0 is all */
	int in, renaming;
	char line[LINE_SIZE], cwd[PATH_SIZE], path[PATH_SIZE], from[PATH_SIZE], reply[LINE_SIZE + 64];
	char source[PATH_SIZE];   /* of XCOPY */
	char wrote[PATH_SIZE];    /* what it writes, or wrote last */
	u8 *block;                /* DATA_SIZE bytes, while the session lasts */
} session;

static vsh_plugin_thread listener;
static session sessions[SESSIONS];

/* ---- waiting and sending ------------------------------------------------------------------------ */

/* 1: `s` is ready for `what`; 0: not within `ms`; -1: broken, or the plugin must stop. */
static int ready(session *c, s32 s, short what, u32 ms)
{
	u32 waited;

	for (waited = 0; waited < ms; waited += STEP_MS) {
		struct pollfd p = { .fd = s, .events = what, .revents = 0 };
		s32 n;

		if (vshPluginShouldStop(&listener) || (c && vshPluginShouldStop(&c->thread)))
			return -1;
		n = netPoll(&p, 1, STEP_MS);
		if (n < 0)
			return -1;
		if (n > 0)
			return 1;
	}
	return 0;
}

/* "Ready" is only room for some of it; a computer that then stops reading would hold netSend, and with it
 * everybody who waits for this plugin to stop. */
static void be_patient(s32 s)
{
	const struct timeval ten = { STALL_MS / 6000, 0 };

	netSetSockOpt(s, SOL_SOCKET, SO_SNDTIMEO, &ten, sizeof(ten));
}

static int send_all(session *c, s32 s, const void *data, u32 length)
{
	const u8 *p = data;

	while (length > 0) {
		s32 n = ready(c, s, POLLOUT, STALL_MS) == 1 ? netSend(s, p, length, 0) : -1;
		if (n <= 0)
			return -1;
		p += n;
		length -= n;
	}
	return 0;
}

static int say(session *c, const char *format, ...)
{
	va_list args;
	int n;

	va_start(args, format);
	n = vsnprintf(c->reply, sizeof(c->reply) - 2, format, args);
	va_end(args);
	if (n < 0)
		return -1;
	if (n > (int)sizeof(c->reply) - 3)
		n = sizeof(c->reply) - 3;
	c->reply[n++] = '\r';
	c->reply[n++] = '\n';
	return send_all(c, c->control, c->reply, n);
}

static void close_socket(s32 *s)
{
	if (*s >= 0)
		netClose(*s);
	*s = -1;
}

/* ---- paths -------------------------------------------------------------------------------------- */

/* `name` as a full, plain path in c->path: 0, or -1 when it is not one. */
static int resolve(session *c, const char *name)
{
	char *out = c->path;
	u32 n = 0;
	const char *part = name;

	if (*name != '/') {
		n = strcmp(c->cwd, "/") == 0 ? 0 : strlen(c->cwd);
		memcpy(out, c->cwd, n);
	}
	while (*part) {
		u32 length = 0;

		while (part[length] && part[length] != '/')
			length++;
		if (length > 0) {
			if ((length == 1 && part[0] == '.') || (length == 2 && part[0] == '.' && part[1] == '.'))
				return -1;
			if (n + 1 + length >= PATH_SIZE)
				return -1;
			out[n++] = '/';
			memcpy(out + n, part, length);
			n += length;
		}
		part += length;
		while (*part == '/')
			part++;
	}
	if (n == 0)
		out[n++] = '/';
	out[n] = 0;
	return 0;
}

static int is_or_in(const char *path, const char *dir)
{
	u32 n = strlen(dir);

	return strncmp(path, dir, n) == 0 && (path[n] == 0 || path[n] == '/');
}

/* The same rules as PS3Upload's paths.rs: other programs may talk to this too. */
static int may_change(const char *path)
{
	static const char *const system_folders[] = { "/dev_hdd0/vsh", "/dev_hdd0/mms", "/dev_hdd0/drm", "/dev_hdd0/data", "/dev_hdd0/vm" };
	static const char *const drives[] = { "/dev_hdd0/", "/dev_hdd1/", "/dev_cf/", "/dev_sd/", "/dev_ms/" };
	u32 i;

	/* What Cobra runs inside the kernel at every start: a wrong file there, and the PS3 does not start. */
	if (strcmp(strrchr(path, '/'), "/boot_plugins_kernel.txt") == 0)
		return 0;
	/* The PS3's own list of packages that wait to be installed: PS3Upload adds to it. */
	if (is_or_in(path, "/dev_hdd0/vsh/game_pkg"))
		return 1;
	for (i = 0; i < sizeof(system_folders) / sizeof(*system_folders); i++)
		if (is_or_in(path, system_folders[i]))
			return 0;
	for (i = 0; i < sizeof(drives) / sizeof(*drives); i++)
		if (strncmp(path, drives[i], strlen(drives[i])) == 0)
			return 1;
	return strncmp(path, "/dev_usb", 8) == 0 && strchr(path + 1, '/') != NULL;
}

static int may_remove(const char *path)
{
	static const char *const kept[] = { "/dev_hdd0/game", "/dev_hdd0/home", "/dev_hdd0/tmp", "/dev_hdd0/theme", "/dev_hdd0/photo",
					    "/dev_hdd0/music", "/dev_hdd0/video", "/dev_hdd0/savedata", "/dev_hdd0/crash", "/dev_hdd0/vsh/game_pkg" };
	u32 i;

	if (!may_change(path))
		return 0;
	for (i = 0; i < sizeof(kept) / sizeof(*kept); i++)
		if (strcmp(path, kept[i]) == 0)
			return 0;
	if (is_or_in(path, "/dev_hdd0/home")) { /* a user, and the folders their account lives in */
		const char *user = path + strlen("/dev_hdd0/home/");
		const char *in = strchr(user, '/');

		if (!in || !strcmp(in, "/exdata") || !strcmp(in, "/savedata") || !strcmp(in, "/trophy") || !strcmp(in, "/localusername"))
			return 0;
	}
	return 1;
}

/* Whether another device sends something here at the moment: it would lose it. The same device may, it knows what it
 * does, and its connection from before a break may still seem to be there. */
static int is_in_use(session *c, const char *path)
{
	int i;

	for (i = 0; i < SESSIONS; i++)
		if (&sessions[i] != c && sessions[i].busy == 1 && sessions[i].peer != c->peer && sessions[i].wrote[0] && is_or_in(sessions[i].wrote, path))
			return 1;
	return 0;
}

static int is_dir(const char *path)
{
	sysFSStat st;

	return strcmp(path, "/") == 0 || (sysLv2FsStat(path, &st) == 0 && (st.st_mode & 0170000) == MODE_DIR);
}

/* ---- data connections --------------------------------------------------------------------------- */

static s32 listen_on(u16 port, int backlog)
{
	struct sockaddr_in a;
	s32 s, on = 1;

	s = netSocket(AF_INET, SOCK_STREAM, 0);
	if (s < 0)
		return -1;
	netSetSockOpt(s, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on));
	memset(&a, 0, sizeof(a));
	a.sin_len = sizeof(a);
	a.sin_family = AF_INET;
	a.sin_port = htons(port);
	a.sin_addr.s_addr = htonl(INADDR_ANY);
	if (netBind(s, (struct sockaddr *)&a, sizeof(a)) < 0 || netListen(s, backlog) < 0) {
		netClose(s);
		return -1;
	}
	return s;
}

static void do_pasv(session *c)
{
	struct sockaddr_in here;
	socklen_t length = sizeof(here);
	u32 ip = 0;
	u16 port = 0;

	close_socket(&c->data);
	close_socket(&c->passive);
	c->passive = listen_on(0, 1);
	if (netGetSockName(c->control, (struct sockaddr *)&here, &length) == 0)
		ip = ntohl(here.sin_addr.s_addr);
	length = sizeof(here);
	if (c->passive >= 0 && netGetSockName(c->passive, (struct sockaddr *)&here, &length) == 0)
		port = ntohs(here.sin_port);
	if (port == 0) {
		close_socket(&c->passive);
		say(c, "421 No connection is free");
		return;
	}
	say(c, "227 Entering Passive Mode (%u,%u,%u,%u,%u,%u)", ip >> 24, ip >> 16 & 255, ip >> 8 & 255, ip & 255, port >> 8, port & 255);
}

/* Takes the data connection PASV announced. */
static int open_data(session *c)
{
	struct sockaddr_in from;
	socklen_t length = sizeof(from);

	if (c->passive < 0)
		return -1;
	while (c->data < 0) {
		if (ready(c, c->passive, POLLIN, 10000) != 1)
			break;
		memset(&from, 0, sizeof(from));
		c->data = netAccept(c->passive, (struct sockaddr *)&from, &length);
		if (c->data < 0)
			break;
		if (from.sin_addr.s_addr != c->peer)
			close_socket(&c->data); /* somebody else: wait for the right one */
		else
			be_patient(c->data);
	}
	close_socket(&c->passive);
	return c->data < 0 ? -1 : 0;
}

/* ---- files -------------------------------------------------------------------------------------- */

static void do_stor(session *c)
{
	u64 at = c->rest, pos = 0, wrote;
	const char *problem = NULL;
	sysFSStat st;
	s32 fd, r;
	u32 have = 0;
	int ended = 0;
	sum_state sum;
	char text[17];

	c->rest = 0;
	sum_begin(&sum);
	if (!may_change(c->path)) {
		say(c, "550 The PS3 needs this place, or it cannot be written");
		return;
	}
	if (at > 0 && (sysLv2FsStat(c->path, &st) != 0 || (u64)st.st_size < at)) {
		say(c, "554 There is less of this file here than that");
		return;
	}
	if (is_in_use(c, c->path)) {
		say(c, "550 Another device is sending something here");
		return;
	}
	if (open_data(c) != 0) {
		say(c, "425 No data connection");
		return;
	}
	strcpy(c->wrote, c->path);
	r = sysLv2FsOpen(c->path, SYS_O_WRONLY | SYS_O_CREAT | (at ? 0 : SYS_O_TRUNC), &fd, 0666, NULL, 0);
	if (r != 0) {
		say(c, "550 This file cannot be written (0x%08x)", (u32)r);
		return;
	}
	if (at > 0 && ((r = sysLv2FsFtruncate(fd, at)) != 0 || (r = sysLv2FsLSeek64(fd, at, 0, &pos)) != 0 || pos != at)) {
		sysLv2FsClose(fd);
		say(c, "550 This file cannot be continued (0x%08x)", (u32)r);
		return;
	}
	say(c, "150 Send it");
	/* Whole blocks go to the drive; a broken connection leaves what came before it. */
	while (!problem && !ended) {
		s32 n = ready(c, c->data, POLLIN, STALL_MS) == 1 ? netRecv(c->data, c->block + have, DATA_SIZE - have, 0) : -1;

		if (n <= 0) {
			ended = 1;
			if (n < 0)
				problem = "426 The connection broke; what arrived was kept";
		} else
			have += n;
		if (have == DATA_SIZE || (ended && have > 0)) {
			wrote = 0;
			r = sysLv2FsWrite(fd, c->block, have, &wrote);
			if (r != 0 || wrote != have)
				problem = "452 The drive is full or did not take it";
			sum_add(&sum, c->block, have);
			have = 0;
		}
	}
	/* The PS3 may start the first one by itself, and a save takes the place of the one that was there: a power cut must
	 * not leave half of it under its name. */
	if ((strncmp(c->path, BOOT_LOADER, sizeof(BOOT_LOADER) - 1) == 0 || strcmp(c->path, KEPT ".new") == 0 || is_or_in(c->path, "/dev_hdd0/tmp/ps3upload/restore"))
	    && sysLv2FsFsync(fd) != 0 && !problem)
		problem = "451 The drive did not take it";
	if (sysLv2FsClose(fd) != 0 && !problem)
		problem = "451 The file could not be finished";
	sysLv2FsChmod(c->path, 0777);
	if (problem)
		say(c, "%s", problem);
	else
		say(c, "226 OK sum=%s", sum_text(sum_end(&sum), text));
}

static void do_retr(session *c)
{
	u64 at = c->rest, left = c->most ? c->most : ~0ull, pos, n;
	s32 fd, r;

	c->rest = c->most = 0;
	r = is_dir(c->path) ? -1 : sysLv2FsOpen(c->path, SYS_O_RDONLY, &fd, 0, NULL, 0);
	if (r != 0) {
		say(c, "550 This file cannot be read (0x%08x)", (u32)r);
		return;
	}
	if ((at > 0 && sysLv2FsLSeek64(fd, at, 0, &pos) != 0) || open_data(c) != 0) {
		sysLv2FsClose(fd);
		say(c, "425 No data connection");
		return;
	}
	say(c, "150 Here it comes");
	for (r = 0; left > 0; left -= n) {
		n = 0;
		r = sysLv2FsRead(fd, c->block, left < DATA_SIZE ? left : DATA_SIZE, &n);
		if (r != 0 || n == 0)
			break;
		if (send_all(c, c->data, c->block, n) != 0) {
			r = -1;
			break;
		}
	}
	sysLv2FsClose(fd);
	/* Without an end the reader would take a cut-off file for a whole one: it checks the size. */
	say(c, r == 0 ? "226 OK" : "426 It could not be sent to the end");
}

/* A 64-bit number as text: the XMB's snprintf takes such numbers only among its first arguments. */
static const char *number(u64 v, char *out)
{
	out += 21;
	*--out = 0;
	do
		*--out = '0' + v % 10;
	while (v /= 10);
	return out;
}

/* The number at the start of *text, which goes on after it and one space. */
static u64 take_number(char **text)
{
	u64 v = 0;

	while (**text >= '0' && **text <= '9')
		v = v * 10 + (*(*text)++ - '0');
	if (**text == ' ')
		(*text)++;
	return v;
}

/* Reads up to `length` bytes of `fd` from `at` on, adds them up, and writes them to `to` when that is a file.
 * Answers how many there were; *r is not 0 after an error. */
static u64 go_through(session *c, s32 fd, s32 to, u64 at, u64 length, sum_state *sum, s32 *r)
{
	u64 pos, n, wrote, done = 0;

	*r = sysLv2FsLSeek64(fd, at, 0, &pos);
	while (*r == 0 && done < length) {
		n = 0;
		*r = sysLv2FsRead(fd, c->block, length - done < DATA_SIZE ? length - done : DATA_SIZE, &n);
		if (*r != 0 || n == 0)
			break;
		sum_add(sum, c->block, n);
		if (to >= 0) {
			wrote = 0;
			*r = sysLv2FsWrite(to, c->block, n, &wrote);
			if (*r == 0 && wrote != n)
				*r = -1; /* no room */
		}
		done += n;
		if (vshPluginShouldStop(&listener) || vshPluginShouldStop(&c->thread))
			*r = -1;
	}
	return done;
}

static void do_sum(session *c, u64 at, u64 length)
{
	sum_state sum;
	char text[17];
	s32 fd, r;
	u64 n;

	sum_begin(&sum);
	r = is_dir(c->path) ? -1 : sysLv2FsOpen(c->path, SYS_O_RDONLY, &fd, 0, NULL, 0);
	if (r == 0) {
		n = go_through(c, fd, -1, at, length, &sum, &r);
		sysLv2FsClose(fd);
		if (r == 0 && n != length) {
			say(c, "554 There is less of this file here than that");
			return;
		}
	}
	if (r != 0)
		say(c, "550 This file cannot be read (0x%08x)", (u32)r);
	else
		say(c, "200 %s", sum_text(sum_end(&sum), text));
}

/* EINVAL, ENOSYS, ENOTSUP: the drive's driver has no such call. */
static int is_unknown_call(s32 r)
{
	return (u32)r == 0x80010002u || (u32)r == 0x80010003u || (u32)r == 0x80010037u;
}

/* A piece of c->source. The file is exactly at + this piece long afterwards. */
static void do_copy(session *c, u64 at, u64 length)
{
	sum_state sum;
	sysFSStat st;
	char text[17], digits[24];
	s32 from, to, r, synced;
	u64 n, pos = 0;

	sum_begin(&sum);
	if (!may_change(c->path) || is_dir(c->path)) {
		say(c, "550 The PS3 needs this place, or it cannot be written");
		return;
	}
	if (!c->source[0] || strcasecmp(c->source, c->path) == 0) {
		say(c, "503 A copy of what?");
		return;
	}
	if (at > 0 && (sysLv2FsStat(c->path, &st) != 0 || (u64)st.st_size < at)) {
		say(c, "554 There is less of this file here than that");
		return;
	}
	if (is_in_use(c, c->path)) {
		say(c, "550 Another device is sending something here");
		return;
	}
	strcpy(c->wrote, c->path);
	r = sysLv2FsOpen(c->source, SYS_O_RDONLY, &from, 0, NULL, 0);
	if (r != 0) {
		say(c, "550 This file cannot be read (0x%08x)", (u32)r);
		return;
	}
	r = sysLv2FsOpen(c->path, SYS_O_WRONLY | SYS_O_CREAT | (at ? 0 : SYS_O_TRUNC), &to, 0666, NULL, 0);
	if (r != 0) {
		sysLv2FsClose(from);
		say(c, "550 This file cannot be written (0x%08x)", (u32)r);
		return;
	}
	if (at > 0 && ((r = sysLv2FsFtruncate(to, at)) != 0 || (r = sysLv2FsLSeek64(to, at, 0, &pos)) != 0 || pos != at))
		n = 0, r = r ? r : -1;
	else
		n = go_through(c, from, to, at, length, &sum, &r);
	sysLv2FsClose(from);
	/* The original may be deleted next, or the USB drive pulled out: this must be on it, not on its way. Not every
	 * kind of drive may know the call: that alone is no failure, except on the internal one. */
	synced = sysLv2FsFsync(to);
	if (synced != 0 && r == 0 && (!is_unknown_call(synced) || strncmp(c->path, "/dev_hdd0/", 10) == 0))
		r = synced;
	if (sysLv2FsClose(to) != 0 && r == 0)
		r = -1;
	sysLv2FsChmod(c->path, 0777);
	if (r != 0)
		say(c, "452 The drive is full or did not take it (0x%08x)", (u32)r);
	else
		say(c, "200 %s sum=%s", number(n, digits), sum_text(sum_end(&sum), text));
}

/* Seconds since 1970 as YYYYMMDDHHMMSS (days to date: Howard Hinnant's civil_from_days). */
static void stamp(u64 seconds, char *out, u32 size)
{
	u32 day = seconds % 86400;
	u32 z = seconds / 86400 + 719468, era = z / 146097, doe = z - era * 146097;
	u32 yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
	u32 doy = doe - (365 * yoe + yoe / 4 - yoe / 100), mp = (5 * doy + 2) / 153;
	u32 d = doy - (153 * mp + 2) / 5 + 1, m = mp < 10 ? mp + 3 : mp - 9;

	snprintf(out, size, "%04u%02u%02u%02u%02u%02u", yoe + era * 400 + (m <= 2), m, d, day / 3600, day / 60 % 60, day % 60);
}

static u64 free_space(const char *drive)
{
	u64 size = 0, free_ = 0;

	lv2syscall3(840, (u64)(unsigned long)drive, (u64)(unsigned long)&size, (u64)(unsigned long)&free_);
	return p1 == 0 ? free_ : 0;
}

static void do_mlsd(session *c)
{
	sysFSDirent entry;
	sysFSStat st;
	u32 used = 0, base;
	int root = strcmp(c->cwd, "/") == 0, broken = 0, whole = 1;
	s32 fd;
	u64 read;

	if (sysLv2FsOpenDir(c->cwd, &fd) != 0) {
		say(c, "550 This folder cannot be read");
		return;
	}
	if (open_data(c) != 0) {
		sysLv2FsCloseDir(fd);
		say(c, "425 No data connection");
		return;
	}
	say(c, "150 Here it comes");
	strcpy(c->path, root ? "" : c->cwd);
	base = strlen(c->path);
	c->path[base++] = '/';
	for (;;) {
		char when[64], digits[24];
		int dir, n;

		read = 0;
		if (sysLv2FsReadDir(fd, &entry, &read) != 0) {
			whole = 0;
			break;
		}
		if (read == 0)
			break;
		if (!strcmp(entry.d_name, ".") || !strcmp(entry.d_name, ".."))
			continue;
		if (base + strlen(entry.d_name) >= PATH_SIZE) {
			whole = 0;
			continue;
		}
		strcpy(c->path + base, entry.d_name);
		if (sysLv2FsStat(c->path, &st) != 0) {
			whole = root; /* a drive without a disc in it, for example */
			continue;
		}
		dir = (st.st_mode & 0170000) == MODE_DIR;
		stamp(st.st_mtime, when, sizeof(when));
		n = snprintf((char *)c->block + used, 512, "type=%s;%s=%s;modify=%s; %s\r\n", dir ? "dir" : "file", dir ? "sizd" : "size",
			     number(root ? (strcmp(entry.d_name, "dev_bdvd") ? free_space(c->path) : 0) : dir ? 0 : (u64)st.st_size, digits), when, entry.d_name);
		if (n > 0 && n < 512)
			used += n;
		if (used > DATA_SIZE - 512) {
			broken = send_all(c, c->data, c->block, used) != 0;
			used = 0;
			if (broken)
				break;
		}
	}
	sysLv2FsCloseDir(fd);
	if (!broken && used > 0)
		broken = send_all(c, c->data, c->block, used) != 0;
	/* What could not be read is not in the list: who copies or deletes by it must know. */
	say(c, broken ? "426 The list could not be sent" : whole ? "226 OK" : "226 part");
}

/* What is in the folder in c->path. One open list for each level; the numbers of files and folders fit 32 bits. */
static void do_size(session *c)
{
	s32 lists[MAX_DEPTH];
	sysFSDirent entry;
	sysFSStat st;
	u64 bytes = 0, read;
	u32 files = 0, folders = 0, n;
	int depth = 0, whole = 1;
	char digits[24];

	if (!is_dir(c->path) || strcmp(c->path, "/") == 0 || sysLv2FsOpenDir(c->path, &lists[0]) != 0) {
		say(c, "550 This folder cannot be read");
		return;
	}
	while (depth >= 0) {
		read = 0;
		if (sysLv2FsReadDir(lists[depth], &entry, &read) != 0)
			whole = read = 0;
		if (read == 0) {
			sysLv2FsCloseDir(lists[depth]);
			if (--depth >= 0)
				*strrchr(c->path, '/') = 0;
			continue;
		}
		if (!strcmp(entry.d_name, ".") || !strcmp(entry.d_name, ".."))
			continue;
		n = strlen(c->path);
		if (n + 1 + strlen(entry.d_name) >= PATH_SIZE) {
			whole = 0;
			continue;
		}
		c->path[n] = '/';
		strcpy(c->path + n + 1, entry.d_name);
		if (sysLv2FsStat(c->path, &st) != 0) {
			whole = 0;
		} else if ((st.st_mode & 0170000) != MODE_DIR) {
			bytes += st.st_size;
			files++;
		} else {
			folders++;
			if (depth + 1 < MAX_DEPTH && sysLv2FsOpenDir(c->path, &lists[depth + 1]) == 0) {
				depth++;
				continue; /* the path stays: it is the folder that is read now */
			}
			whole = 0;
		}
		c->path[n] = 0;
		if (vshPluginShouldStop(&listener) || vshPluginShouldStop(&c->thread)) {
			whole = 0;
			while (depth >= 0)
				sysLv2FsCloseDir(lists[depth--]);
		}
	}
	say(c, "200 %s %u %u %s", number(bytes, digits), files, folders, whole ? "whole" : "part");
}

/* Deletes what is in the folder in c->path, and the folder. Goes down by adding to the path and back
 * up by cutting it, so that it needs no stack for the depth. */
static s32 remove_tree(session *c)
{
	sysFSDirent entry;
	u32 top = strlen(c->path);
	int depth = 0;

	for (;;) {
		s32 fd, r;
		u64 read;
		u32 n = strlen(c->path);
		int down = 0;

		r = sysLv2FsOpenDir(c->path, &fd);
		if (r != 0)
			return r;
		for (;;) {
			read = 0;
			r = sysLv2FsReadDir(fd, &entry, &read);
			if (r != 0 || read == 0)
				break;
			if (!strcmp(entry.d_name, ".") || !strcmp(entry.d_name, ".."))
				continue;
			if (n + 1 + strlen(entry.d_name) >= PATH_SIZE || depth >= MAX_DEPTH) {
				r = -1;
				break;
			}
			c->path[n] = '/';
			strcpy(c->path + n + 1, entry.d_name);
			if (sysLv2FsUnlink(c->path) == 0) {
				/* Lists change while files go: start this folder again. */
				c->path[n] = 0;
				down = 2;
				break;
			}
			if (!is_dir(c->path)) {
				r = -1;
				break;
			}
			down = 1;
			break;
		}
		sysLv2FsCloseDir(fd);
		if (r != 0)
			return r;
		if (vshPluginShouldStop(&c->thread))
			return -1;
		if (down == 1) {
			depth++;
			continue;
		}
		if (down == 2)
			continue;
		r = sysLv2FsRmdir(c->path);
		if (r != 0 || n == top)
			return r;
		*strrchr(c->path, '/') = 0;
		depth--;
	}
}

/* ---- the console -------------------------------------------------------------------------------- */

/* helper_stop is on its way: nothing may begin that the menu or the loader would come back for. Each side says first what it
 * does and then looks at the other's, so at least one of them sees it. */
static volatile s32 leaving;

#include "helper_care.h"

static void do_info(session *c)
{
	u8 mode = 0, speed = 0;
	char clock[80], itself[80], more[240];
	s32 zone, summer;
	int there = fan_read(&mode, &speed) == 0;

	/* In steps: the XMB's snprintf takes only its first few values for sure. */
	if (zone_read(&zone, &summer) == 0)
		snprintf(clock, sizeof(clock), "time=%u zone=%d summer=%d", (u32)clock_now(), zone, summer);
	else
		snprintf(clock, sizeof(clock), "time=%u", (u32)clock_now());
	snprintf(itself, sizeof(itself), "itself=%d lead=%d mended=%d ended=%d", clock_itself, clock_lead, clock_mended, care_ended);
	snprintf(more, sizeof(more), "%s choice=%s keep=%u trouble=%u %s", clock, fan_choices[fan.choice].name, fan.keep, fan.trouble, itself);
	say(c, "211 cpu=%u rsx=%u fan=%d mode=%u policy=%u %s", degrees(0), degrees(1), there ? speed * 100 / 255 : -1, vshmain_get_running_mode(),
	    there ? mode : 0, more);
}

/* ---- installing a package ------------------------------------------------------------------------ */

/* The XMB installs a package itself when it is asked the way webMAN MOD and PS3HEN do it: its part for games
 * (game_ext_plugin) is loaded, and in the function it calls then, told to show its page and install. */
#ifdef SHIM_H
u64 fake_xmb_call(u32 interface, int entry, u64 a, u64 b, u64 c);
#define xmb_call fake_xmb_call
#define CALLBACK(f) ((u64)(uintptr_t)(f))
#else
#include <ppu-asm.h>
u64 vsh_call(u32 function, u64 a, u64 b, u64 c);
#define CALLBACK(f) __get_opd32(f)
static u64 xmb_call(u32 interface, int entry, u64 a, u64 b, u64 c)
{
	return vsh_call(((const u32 *)(unsigned long)interface)[entry], a, b, c);
}
#endif
#define XMB_LOAD_PLUGIN 3 /* of xmb_plugin's "XMM0" */
#define GAME_EXT 0x16
#define GAME_EXT_LOAD_PAGE 0 /* of game_ext_plugin's 1 */
#define GAME_EXT_INSTALL 34

static char package[PATH_SIZE] __attribute__((aligned(16)));
/* The XMB was told to call install_now and has not yet; it may take its time. Until then no other install may be
 * asked for, and above all this plugin must stay where it is. */
static volatile s32 installing;
/* The XMB got `package` from us at least once, and reads it while it installs. */
static volatile s32 installs;

/* The loader is being renewed: it must not wait for us while we wait for it. */
static volatile s32 renewing;

/* On the XMB's own thread. */
static void install_now(void)
{
	u32 plugin = paf_view_find("game_ext_plugin");
	u32 interface = plugin ? paf_plugin_get_interface(plugin, 1) : 0;

	if (interface) {
		xmb_call(interface, GAME_EXT_LOAD_PAGE, 0, 0, 0);
		installs = 1;
		xmb_call(interface, GAME_EXT_INSTALL, COBRA_PTR(package), 0, 0);
	}
	installing = 0;
}

static void do_install(session *c)
{
	u32 length = strlen(c->path), xmb, interface;
	sysFSStat st;

	if (length < 5 || strcasecmp(c->path + length - 4, ".pkg") != 0 || sysLv2FsStat(c->path, &st) != 0) {
		say(c, "550 This is not a package on the PS3");
		return;
	}
	if (!menu_is_calm()) {
		say(c, "550 The PS3 is not in its menu, or it installs something");
		return;
	}
	xmb = paf_view_find("xmb_plugin");
	interface = xmb ? paf_plugin_get_interface(xmb, 0x584D4D30) : 0;
	if (!interface) {
		say(c, "550 The PS3's menu does not offer this");
		return;
	}
	if (__sync_lock_test_and_set(&installing, 1)) {
		say(c, "550 The PS3 installs something already");
		return;
	}
	__sync_synchronize();
	if (leaving) {
		installing = 0;
		say(c, "550 PS3Upload is being renewed on the PS3. Try again");
		return;
	}
	strcpy(package, c->path);
	xmb_call(interface, XMB_LOAD_PLUGIN, GAME_EXT, CALLBACK(install_now), 0);
	for (length = 0; length < 50 && installing; length++)
		sysUsleep(100 * 1000);
	if (installing) /* it stays so: the menu may still call */
		say(c, "550 The PS3's menu did not answer");
	else
		say(c, "200 OK");
}

static void do_power(session *c, const char *what)
{
	u64 how = !strcmp(what, "restart") ? 0x8201 : !strcmp(what, "off") ? 0x1100 : 0;

	if (how == 0) {
		say(c, "501 restart or off");
		return;
	}
	say(c, "221 Good bye");
	fan_leave();
	sysLv2FsUnlink(TRYING);
	sysUsleep(500 * 1000);
	/* Present after a power cut; the PS3 would check its drive for minutes at the next start. */
	sysLv2FsUnlink("/dev_hdd0/tmp/turnoff");
	lv2syscall4(379, how, 0, 0, 0);
	(void)p1;
}

/* Cobra takes no lock of its own: two sessions at once could get the same place for two plugins. */
static volatile s32 changing;

static void change_begin(void)
{
	while (__sync_lock_test_and_set(&changing, 1))
		sysUsleep(20 * 1000);
}

static void change_end(void)
{
	__sync_lock_release(&changing);
}

#include "games.h"

/* The loader's file was renewed: the new one takes the place of the one that runs, now, in a quiet menu, and not
 * while the menu is busy with opening our app. */
static void do_loader(session *c)
{
	u32 slot = cobra_find_plugin(BOOT_LOADER);
	s32 r;

	if (!slot)
		say(c, "200 none"); /* it was started in another way */
	else if (same_runs())
		say(c, "200 same");
	else if (!menu_is_calm())
		say(c, "550 The PS3 is not in its menu, or it installs something");
	else {
		renewing = 1;
		__sync_synchronize();
		if (leaving)
			say(c, "550 PS3Upload is being renewed on the PS3. Try again");
		else if ((r = cobra_unload_plugin(slot)) != 0)
			say(c, "550 The loader that runs does not stop (0x%08x)", (u32)r);
		else if ((slot = cobra_load_into_free_slot(BOOT_LOADER, &r)) != 0)
			say(c, "200 slot %u", slot);
		else
			say(c, "550 The PS3 did not start it (0x%08x)", (u32)r);
		renewing = 0;
	}
}

static void do_plugin(session *c, const char *file, const char *what)
{
	u32 slot = cobra_find_plugin(file);
	s32 r = slot ? cobra_unload_plugin(slot) : 0;

	if (r != 0)
		say(c, "550 The plugin that runs does not stop (0x%08x)", (u32)r);
	else if (strcmp(what, "start") != 0)
		say(c, "200 OK");
	else if ((slot = cobra_load_into_free_slot(file, &r)) != 0)
		say(c, "200 slot %u", slot);
	else
		say(c, "550 The PS3 did not start it (0x%08x)", (u32)r);
}

static void do_boot(session *c, const char *what)
{
	int on = strcmp(what, "on") == 0;
	sysFSStat st;
	int now;

	if (on && sysLv2FsStat(BOOT_LOADER, &st) != 0) {
		say(c, "550 PS3Upload is not installed on the PS3");
		return;
	}
	if (fan.choice && strcmp(what, "off") == 0) {
		say(c, "550 PS3Upload looks after the fan, so it has to start with the PS3. Let the PS3 decide about its fan first");
		return;
	}
	if (on)
		sysLv2FsUnlink(FAN_BOOT); /* somebody wants it for itself */
	now = on || strcmp(what, "off") == 0 ? boot_set(on, (char *)c->block, BOOT_SIZE) : boot_get((char *)c->block, BOOT_SIZE);
	if (now < 0)
		say(c, "550 The PS3's list of plugins cannot be changed");
	else
		say(c, "200 %s", now ? "on" : "off");
}

/* ---- commands ----------------------------------------------------------------------------------- */

/* 0 ends the session. */
static int command(session *c)
{
	char *word = c->line, *rest = strchr(word, ' ');
	int renaming = c->renaming;

	if (rest)
		*rest++ = 0;
	else
		rest = word + strlen(word);
	c->renaming = 0;

#define IS(name) (strcasecmp(word, name) == 0)
	if (IS("QUIT")) {
		say(c, "221 Good bye");
		return 0;
	}
	if (IS("USER") || IS("PASS")) {
		say(c, "230 OK");
	} else if (IS("TYPE") || IS("NOOP")) {
		say(c, "200 OK");
	} else if (IS("PASV")) {
		do_pasv(c);
	} else if (IS("REST")) {
		c->rest = 0;
		while (*rest >= '0' && *rest <= '9')
			c->rest = c->rest * 10 + (*rest++ - '0');
		say(c, "350 OK");
	} else if (IS("MLSD")) {
		do_mlsd(c);
	} else if (IS("XINFO")) {
		do_info(c);
	} else if (IS("XNOTE")) {
		if (strlen(rest) > 200) { /* on a whole character */
			char *end = rest + 200;

			while ((*end & 0xC0) == 0x80)
				end--;
			*end = 0;
		}
		vshNotify(rest);
		say(c, "200 OK");
	} else if (IS("XPOWER")) {
		do_power(c, rest);
	} else if (IS("XPLAY")) {
		change_begin();
		do_plugin(c, PLAY, rest);
		change_end();
	} else if (IS("XRUN")) {
		change_begin();
		do_plugin(c, RUN, rest);
		change_end();
	} else if (IS("XFAN")) {
		do_fan(c, rest);
	} else if (IS("XCLOCK")) {
		do_clock(c, rest);
	} else if (IS("XLOADER")) {
		change_begin();
		do_loader(c);
		change_end();
	} else if (IS("XPART")) {
		c->most = take_number(&rest);
		say(c, "200 OK");
	} else if (IS("XGAME") || IS("XDISC")) {
		int disc = IS("XDISC");

		change_begin();
		if (disc)
			do_disc(c, rest);
		else
			do_game(c, rest);
		change_end();
	} else if (IS("XBOOT")) {
		do_boot(c, rest);
	} else if (IS("XSUM") || IS("XCOPY")) {
		int copy = IS("XCOPY");
		u64 at = take_number(&rest), length = take_number(&rest);

		if (!*rest || resolve(c, rest) != 0)
			say(c, "553 This is not a path the PS3 can use");
		else if (copy)
			do_copy(c, at, length);
		else
			do_sum(c, at, length);
	} else if (!*rest) {
		say(c, "500 What?");
	} else if (resolve(c, rest) != 0) {
		say(c, "553 This is not a path the PS3 can use");
	} else if (IS("CWD")) {
		if (is_dir(c->path)) {
			strcpy(c->cwd, c->path);
			say(c, "250 OK");
		} else
			say(c, "550 This is not a folder");
	} else if (IS("SIZE")) {
		sysFSStat st;
		char digits[24];

		if (sysLv2FsStat(c->path, &st) == 0 && (st.st_mode & 0170000) != MODE_DIR)
			say(c, "213 %s", number(st.st_size, digits));
		else
			say(c, "550 This is not a file");
	} else if (IS("XINSTALL")) {
		do_install(c);
	} else if (IS("XSIZE")) {
		do_size(c);
	} else if (IS("XFROM")) {
		sysFSStat st;
		char digits[24];

		c->source[0] = 0;
		if (sysLv2FsStat(c->path, &st) == 0 && (st.st_mode & 0170000) != MODE_DIR) {
			strcpy(c->source, c->path);
			say(c, "200 %s", number(st.st_size, digits));
		} else
			say(c, "550 This is not a file");
	} else if (IS("STOR")) {
		do_stor(c);
	} else if (IS("RETR")) {
		do_retr(c);
	} else if (IS("MKD")) {
		say(c, may_change(c->path) && sysLv2FsMkdir(c->path, 0777) == 0 ? "257 OK" : "550 This folder cannot be made");
	} else if ((IS("DELE") || IS("RMD") || IS("RNFR") || IS("RNTO")) && is_in_use(c, c->path)) {
		say(c, "550 Another device is sending something here");
	} else if (IS("DELE")) {
		say(c, may_remove(c->path) && !is_dir(c->path) && sysLv2FsUnlink(c->path) == 0 ? "250 OK" : "550 This file cannot be deleted");
	} else if (IS("RMD")) {
		say(c, may_remove(c->path) && is_dir(c->path) && remove_tree(c) == 0 ? "250 OK" : "550 This folder cannot be deleted");
	} else if (IS("RNFR")) {
		sysFSStat st;

		if (may_remove(c->path) && sysLv2FsStat(c->path, &st) == 0) {
			strcpy(c->from, c->path);
			c->renaming = 1;
			say(c, "350 To what?");
		} else
			say(c, "550 This cannot be renamed");
	} else if (IS("RNTO")) {
		sysFSStat st;
		int taken = strcasecmp(c->from, c->path) != 0 && sysLv2FsStat(c->path, &st) == 0;

		say(c, renaming && !taken && may_change(c->path) && sysLv2FsRename(c->from, c->path) == 0 ? "250 OK" : "550 This cannot be renamed to that");
	} else
		say(c, "500 What?");
#undef IS
	/* A data connection serves one transfer. */
	if (strcasecmp(word, "PASV") && strcasecmp(word, "REST") && strcasecmp(word, "XPART") && strcasecmp(word, "TYPE") && strcasecmp(word, "NOOP")) {
		close_socket(&c->data);
		c->rest = c->most = 0;
	}
	return 1;
}

/* Also yes when the PS3 does not say. */
static int memory_is_there(u32 bytes)
{
	static u32 zero;
	u32 size[2] = { zero, zero }; /* all of it, free */
	lv2syscall3(352, COBRA_PTR(size), 0, 0);

	return (s32)p1 != 0 || size[1] >= bytes;
}

static void talk(vsh_plugin_thread *t)
{
	static volatile s32 taking;
	session *c = (session *)t;
	sys_mem_addr_t memory = 0;
	int no_memory;

	/* 64 KiB pages; the XMB's own heap is small. A game that starts needs some of what is left. */
	while (__sync_lock_test_and_set(&taking, 1)) /* or several see the same free memory */
		sysUsleep(5 * 1000);
	no_memory = !memory_is_there(DATA_SIZE + 192 * 1024) || sysMemoryAllocate(DATA_SIZE, 0x200, &memory) != 0;
	__sync_lock_release(&taking);
	if (no_memory) {
		say(c, "421 The PS3 has no memory left for this");
		goto out;
	}
	c->block = (u8 *)(unsigned long)memory;
	strcpy(c->cwd, "/");
	say(c, "220 PS3Upload helper " VERSION);
	for (;;) {
		char *end;
		s32 n;

		while ((end = memchr(c->line, '\n', c->in)) != NULL) {
			*end = 0;
			if (end > c->line && end[-1] == '\r')
				end[-1] = 0;
			/* One command at a time: the client waits for the answer. */
			c->in = 0;
			if (!command(c))
				goto out;
		}
		if (c->in >= LINE_SIZE - 1)
			break;
		if (ready(c, c->control, POLLIN, IDLE_MS) != 1)
			break;
		n = netRecv(c->control, c->line + c->in, LINE_SIZE - 1 - c->in, 0);
		if (n <= 0)
			break;
		c->in += n;
	}
out:
	close_socket(&c->data);
	close_socket(&c->passive);
	close_socket(&c->control);
	if (memory)
		sysMemoryFree(memory);
	c->busy = 2;
}

/* ---- the door ----------------------------------------------------------------------------------- */

static int is_private(u32 ip)
{
	return ip >> 24 == 10 || ip >> 20 == 0xAC1 || ip >> 16 == 0xC0A8 || ip >> 16 == 0xA9FE || ip >> 24 == 127;
}

static void welcome(s32 client, u32 peer)
{
	static const char full[] = "421 Too many connections\r\n";
	int i;

	for (i = 0; i < SESSIONS; i++) {
		session *c = &sessions[i];

		if (c->busy == 2) {
			vshPluginThreadStop(&c->thread);
			c->busy = 0;
		}
		if (c->busy == 0) {
			s32 on = 1;

			memset(c, 0, sizeof(*c));
			c->control = client;
			c->passive = c->data = -1;
			c->peer = peer;
			c->busy = 1;
			netSetSockOpt(client, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on));
			if (vshPluginThreadStart(&c->thread, talk, 1000, 0x4000, "ps3upload_session") == 0)
				return;
			c->busy = 0;
			break;
		}
	}
	netSend(client, full, sizeof(full) - 1, 0);
	netClose(client);
}

static void serve(vsh_plugin_thread *t)
{
	s32 port = -1;
	int i;

	while (!vshPluginShouldStop(t)) {
		struct sockaddr_in from;
		s32 client;
		int r;

		if (port < 0 && (port = listen_on(PORT, SESSIONS)) < 0) {
			sysUsleep(500 * 1000);
			continue;
		}
		r = ready(NULL, port, POLLIN, 60000);
		if (r == 0)
			continue;
		client = r == 1 ? take_client(port, &from) : PORT_BROKEN;
		if (client == NOBODY)
			continue;
		if (client < 0) {
			close_socket(&port);
			sysUsleep(500 * 1000);
		} else if (is_private(ntohl(from.sin_addr.s_addr))) {
			be_patient(client);
			welcome(client, from.sin_addr.s_addr);
		} else
			netClose(client);
	}
	close_socket(&port);
	for (i = 0; i < SESSIONS; i++)
		if (sessions[i].busy)
			vshPluginThreadStop(&sessions[i].thread);
}

int helper_start(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	vshPluginThreadStart(&listener, serve, 1000, 0x4000, "ps3upload_helper");
	vshPluginThreadStart(&carer, take_care, 1000, 0x4000, "ps3upload_care");
	return SYS_PRX_RESIDENT;
}

int helper_stop(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	leaving = 1;
	__sync_synchronize();
	if (installing || renewing || (installs && paf_view_find("game_plugin"))) {
		leaving = 0;
		return SYS_PRX_STOP_FAIL; /* the menu still uses something of ours, or the loader is being renewed */
	}
	/* The fan stays with whoever has it: Cobra's control goes on without us, and the next helper takes the choice up. */
	vshPluginThreadStop(&carer);
	vshPluginThreadStop(&listener);
	return SYS_PRX_STOP_OK;
}
