/* PS3Upload's play plugin, sent only when somebody wants to control the PS3 from the computer. TCP 9142, one
 * computer at a time, one line per command:
 *
 *   PAD b1 b2 ps lx ly rx ry   seven hex bytes: the state of a controller of our own. No answer.
 *   SCREEN                     every other line of the menu's picture, made smaller, the even and the odd ones in turn:
 *                              "SCREEN <width> <height> <first line>", then a JPEG of half that height in parts, each
 *                              after its length (two bytes), up to one of length 0. "SCREEN 0 0 0" and nothing more: a
 *                              game has the screen, or gets it soon. Only reads. PAD is still heard while it goes over, and one more
 *                              SCREEN: it is answered next.
 *   PAIRED                     the devices paired for Remote Play, from the PS3's settings file. Read only:
 *                              "DEVICE <slot> <type> <address> <id> <key>" each, then "END".
 *   SLOTS                      the places for such devices: "SLOT <slot> used|free|missing", then "END".
 *   PAIR address id key        puts a device of our own into the first free place: "DONE <slot> <copy>".
 *   UNPAIR slot id             empties that place again, if it is that device: "DONE <slot> <copy>".
 *
 * The last two change the PS3's settings file, after a copy to the drive. Only values that are there already
 * are written over, 42 bytes in all; nothing moves. The PS3 must be restarted at once, or the XMB may write
 * its own settings back. PS3Upload does not send them: only scripts/pair_ps3.py does, with the owner there.
 *
 * The controller exists while the connection does: when the computer goes away, nothing stays pressed. */
#include <stdio.h>
#include <string.h>
#include <io/pad.h>
#include <net/net.h>
#include <net/poll.h>
#include <net/socket.h>
#include <netinet/in.h>
#include <ppu-lv2.h>
#include <sys/file.h>
#include <sys/moduleexport.h>
#include <sys/systime.h>
#include <vsh/plugin.h>
#include <vsh/vsh.h>

#include "accept.h"
#include "jpeg.h"
#include "menu.h"

#define VERSION "0.0.10"
#define PORT 9142
#ifndef TCP_NODELAY
#define TCP_NODELAY 1
#endif
#define STEP_MS 250

SYS_MODULE_INFO(ps3upload_play, 0, 0, 1);
SYS_MODULE_START(play_start);
SYS_MODULE_STOP(play_stop);

/* From the XMB's drawing library (stub/paf). */
u32 paf_display_width(void);
u32 paf_display_height(void);
s32 paf_display_pitch(u32 *pitch, u32 *depth);
#ifdef SHIM_H
u32 fake_memory(u32 address);
#define MEMORY(address) fake_memory(address)
#else
#define MEMORY(address) (*(volatile u32 *)(unsigned long)(address))
#endif

static vsh_plugin_thread worker;
static s32 pad = -1;

/* ---- the controller ----------------------------------------------------------------------------- */

/* The numbers of the PS3's pad library: places in the list of buttons, then the bits. */
enum { DIGITAL1 = 2, DIGITAL2, RIGHT_X, RIGHT_Y, LEFT_X, LEFT_Y, PRESSURE, SENSOR = 20, CODES = 24 };
/* How hard a button is pressed goes in the 12 places from PRESSURE on, in this order. */
static const struct { u8 second, bit; } pressures[12] = {
	{ 0, 0x20 }, { 0, 0x80 }, { 0, 0x10 }, { 0, 0x40 },	/* right, left, up, down */
	{ 1, 0x10 }, { 1, 0x20 }, { 1, 0x40 }, { 1, 0x80 },	/* triangle, circle, cross, square */
	{ 1, 0x04 }, { 1, 0x08 }, { 1, 0x01 }, { 1, 0x02 },	/* L1, R1, L2, R2 */
};

static void pad_state(padData *d, const u8 s[7])
{
	u16 *b = (u16 *)&d->button[0];
	int i;

	memset(d, 0, sizeof(*d));
	d->len = CODES;
	b[0] = s[2] ? 1 : 0; /* the PS button, which only such a controller of our own has here */
	b[DIGITAL1] = s[0];
	b[DIGITAL2] = s[1];
	b[LEFT_X] = s[3];
	b[LEFT_Y] = s[4];
	b[RIGHT_X] = s[5];
	b[RIGHT_Y] = s[6];
	for (i = 0; i < 12; i++)
		b[PRESSURE + i] = s[pressures[i].second] & pressures[i].bit ? 0xFF : 0;
	for (i = 0; i < 4; i++)
		b[SENSOR + i] = 0x200;
}

static u64 now_us(void)
{
	u64 s = 0, ns = 0;

	sysGetCurrentTime(&s, &ns);
	return s * 1000000 + ns / 1000;
}

static int pad_connect(void)
{
	static u8 data[0x114];
	static u64 failed;
	s32 port;

	if (pad >= 0)
		return 0;
	if (failed && now_us() - failed < 5 * 1000000) /* not again for every line that comes */
		return -1;
	failed = 0;
	/* As webMAN MOD does it: every ability, then also into games. */
	{ lv2syscall4(574, (u64)(unsigned long)data, (u64)(unsigned long)&pad, 5, 0xFFFF << 1); (void)p1; }
	sysUsleep(500 * 1000);
	if (pad < 0) {
		failed = now_us();
		return -1;
	}
	{ lv2syscall4(573, pad, 0x100, 1, 4); (void)p1; }
	port = ioPadLddGetPortNo(pad);
	if (port >= 0)
		ioPadSetPortSetting(port, 0x6); /* pressure and motion */
	return 0;
}

static void pad_gone(void)
{
	static const u8 nothing[7] = { 0, 0, 0, 0x80, 0x80, 0x80, 0x80 };
	padData d;

	if (pad < 0)
		return;
	pad_state(&d, nothing);
	ioPadLddDataInsert(pad, &d);
	sysUsleep(50 * 1000);
	/* One that stays is used again: too many of them would leave no place for a real one. */
	if (ioPadLddUnregisterController(pad) == 0)
		pad = -1;
}

/* ---- the connection ----------------------------------------------------------------------------- */

/* 1: something came; 0: not in this time (0 ms: only looks); -1: over. */
static int ready(vsh_plugin_thread *t, s32 s, u32 ms)
{
	u32 waited;

	if (ms == 0) {
		struct pollfd p = { .fd = s, .events = POLLIN, .revents = 0 };
		s32 n = vshPluginShouldStop(t) ? -1 : netPoll(&p, 1, 0);

		return n < 0 ? -1 : n > 0;
	}
	for (waited = 0; waited < ms; waited += STEP_MS) {
		struct pollfd p = { .fd = s, .events = POLLIN, .revents = 0 };
		s32 n;

		if (vshPluginShouldStop(t))
			return -1;
		n = netPoll(&p, 1, STEP_MS);
		if (n != 0)
			return n < 0 ? -1 : 1;
	}
	return 0;
}

static int hex(char c)
{
	return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
}

/* A press and its end can arrive together when the network is busy. The XMB and games look only 30 to 60 times a
 * second: every state of the buttons stays for a moment, or a quick press is never seen. */
#define SEEN_AFTER_US (50 * 1000)

static void let_it_be_seen(const u8 state[7])
{
	static u8 last[3];
	static u64 since;
	u64 now;

	if (memcmp(last, state, 3) == 0)
		return;
	now = now_us();
	if (now >= since && now - since < SEEN_AFTER_US) {
		sysUsleep(SEEN_AFTER_US - (now - since));
		now = since + SEEN_AFTER_US;
	}
	since = now;
	memcpy(last, state, 3);
}

/* "PAD 00 40 00 80 80 80 80" */
static void do_pad(const char *text)
{
	u8 state[7];
	padData d;
	int i;

	for (i = 0; i < 7; i++) {
		int high, low;

		while (*text == ' ')
			text++;
		high = hex(text[0]);
		low = high < 0 ? -1 : hex(text[1]);
		if (low < 0)
			return;
		state[i] = high << 4 | low;
		text += 2;
	}
	if (pad_connect() != 0)
		return;
	let_it_be_seen(state);
	pad_state(&d, state);
	ioPadLddDataInsert(pad, &d);
}

/* ---- the menu's picture ------------------------------------------------------------------------- */

/* The PS3's video memory as the XMB sees it, and where the XMB keeps the place of the picture it shows (both
 * as webMAN MOD uses them for its screenshots). */
#define VIDEO 0xC0000000u
#define VIDEO_SIZE 0x0FE00000u
#define SHOWN_AT 0x60201104u
#define WIDEST 640

/* One picture on its way; `row` == `height`: none. */
static struct { u32 size, pitch, step, width, height, row; } picture;
/* The line the next one starts with, and whether it was asked for already. */
static u32 odd, wanted;

static int send_all(s32 s, const void *data, u32 size)
{
	const char *p = data;

	while (size > 0) {
		s32 n = netSend(s, p, size, 0);

		if (n <= 0)
			return -1;
		p += n;
		size -= n;
	}
	return 0;
}

/* The video memory is the menu's only while nothing else starts. Read a moment too late, it froze the whole menu
 * (seen on a PS3, 2026-12-24, as an app was opened). So nothing here is read, not even the place of the picture,
 * without a look at the menu just before, and a line looks again on its way. */
/* How often in a row it was so when somebody asked. After a game the menu gets a moment to come back. */
#define CALM 2
static u32 calm;

static int still_calm(void)
{
	if (calm && !menu_is_calm())
		calm = 0; /* also for the rest of this picture */
	return calm != 0;
}

/* The place of the picture that is shown now. 0: that cannot be; better no picture than a read from a wrong place. */
static u32 shown_now(void)
{
	u32 start = MEMORY(SHOWN_AT);

	return start % 4 == 0 && start < VIDEO_SIZE && picture.size <= VIDEO_SIZE - start ? VIDEO + start : 0;
}

static int screen_begin(s32 s)
{
	u32 width, height, depth = 0;
	char line[40];

	memset(&picture, 0, sizeof(picture));
	if (!menu_is_calm())
		calm = 0;
	else if (calm < CALM)
		calm++;
	else if (paf_display_pitch(&picture.pitch, &depth) == 0) {
		width = paf_display_width();
		height = paf_display_height();
		picture.size = picture.pitch * height;
		if (width >= 320 && width <= 1920 && height >= 240 && height <= 1088 && picture.pitch >= width * 4 && picture.pitch <= 16384
		    && picture.pitch % 4 == 0 && shown_now()) {
			picture.step = (width + WIDEST - 1) / WIDEST;
			if (width <= 720)
				picture.step = 1;
			picture.width = width / picture.step & ~15u;
			picture.height = height / picture.step & ~1u;
			odd = !odd;
			picture.row = odd;
		}
	}
	if (send_all(s, line, snprintf(line, sizeof(line), "SCREEN %u %u %u\n", picture.width, picture.height, picture.row)) != 0)
		return -1;
	if (picture.height)
		jpeg_begin(s, picture.width, picture.height / 2);
	return 0;
}

/* One line of what is shown. The XMB draws the next picture elsewhere and then shows that; the old place is wiped
 * and drawn on. So a line counts only when its picture was still shown at its end. */
static void read_line(u32 row, u32 *to)
{
	int tries;

	for (tries = 0; tries < 4; tries++) {
		u32 start, at, x;

		if (!still_calm())
			break;
		start = shown_now();
		if (!start)
			break;
		at = start + row * picture.step * picture.pitch;
		/* 0.6 microseconds each, and nearly twice that for 8 bytes; more threads do not help (measured on a PS3). */
		for (x = 0; x < picture.width; x++, at += picture.step * 4) {
			if (x % 64 == 63 && !still_calm())
				break;
			to[x] = MEMORY(at) & 0xFFFFFF;
		}
		if (!still_calm())
			break;
		if (shown_now() == start)
			return;
	}
	if (tries < 4)
		memset(to, 0, picture.width * 4);
}

/* The next few lines of it. */
static int screen_go_on(void)
{
	u32 i;

	for (i = 0; i < STRIP; i++)
		if (picture.row + 2 * i < picture.height)
			read_line(picture.row + 2 * i, strip[i]);
		else /* the last strip can be shorter */
			memcpy(strip[i], strip[i - 1], picture.width * 4);
	picture.row += 2 * STRIP;
	if (jpeg_strip(picture.width) != 0)
		return -1;
	return picture.row < picture.height ? 0 : jpeg_end();
}

/* The settings file: names from 0x10 on, values from 0xFFF2 on, each list with an end mark.
 *   name:  2 bytes, length (2), 1 byte, the text, 0
 *   value: 2 bytes (0x7A..: deleted), the place of its name counted from 0x10 (2), 2 bytes, length (2), type,
 *          the data, 1 byte
 * Every step is checked: when anything is out of order, nothing is used and nothing is written. Only what
 * belongs to Remote Play leaves the PS3; the file has accounts in it too. */
#define SETTINGS "/dev_flash2/etc/xRegistry.sys"
#define COPIES "/dev_hdd0/tmp/ps3upload"
#define NAMES 0x10
#define MARK 0xFFF0
#define VALUES 0xFFF2
#define SLOTS 8

enum { MAC, ID, KEY, TYPE, FIELDS };
static const struct { const char *name; u8 size, kind; } fields[FIELDS] = {
	{ "macAddress", 6, 2 }, { "id", 16, 2 }, { "key", 16, 2 }, { "keyType", 4, 1 },
};
/* name: the place of its name; at: where its data is in the file */
static struct { u32 name[FIELDS], at[FIELDS]; u8 value[FIELDS][16]; } devices[SLOTS];

static struct { s32 fd; u32 at, have; u8 b[4096] __attribute__((aligned(16))); } file;

/* n (up to 64) bytes from place `at` on. NULL: the file ends before. */
static const u8 *part(u32 at, u32 n)
{
	u64 pos, got;

	if (at < file.at || at + n > file.at + file.have) {
		file.at = at;
		file.have = 0;
		if (sysLv2FsLSeek64(file.fd, at, 0, &pos) != 0)
			return NULL;
		while (file.have < sizeof(file.b)) {
			if (sysLv2FsRead(file.fd, file.b + file.have, sizeof(file.b) - file.have, &got) != 0)
				return NULL;
			if (got == 0)
				break;
			file.have += got;
		}
		if (file.have < n)
			return NULL;
	}
	return file.b + (at - file.at);
}

static int is_end(const u8 *b)
{
	static const u8 end[5] = { 0xAA, 0xBB, 0xCC, 0xDD, 0xEE };

	return memcmp(b, end, 5) == 0;
}

static u32 two(const u8 *b)
{
	return b[0] << 8 | b[1];
}

static int known(u32 slot, u32 f)
{
	return devices[slot].at[f] != 0;
}

static int read_names(void)
{
	static const char start[] = "/setting/premo/psp0";
	const u32 skip = sizeof(start) - 1;
	const u8 *b;
	u32 at, length, f;

	for (at = NAMES; at + 5 <= MARK; at += length + 6) {
		if (!(b = part(at, 5)))
			return -1;
		if (is_end(b))
			return 0;
		length = two(b + 2);
		if (!length || at + length + 6 > MARK || !(b = part(at + 5, 1)) || *b != '/' || !(b = part(at + 5 + length, 1)) || *b)
			return -1;
		if (length < skip + 3 || length > 63 || !(b = part(at + 5, length + 1)) || memcmp(b, start, skip) != 0)
			continue;
		b += skip;
		for (f = 0; f < FIELDS; f++)
			if (b[0] >= '1' && b[0] <= '0' + SLOTS && b[1] == '/' && strcmp((const char *)b + 2, fields[f].name) == 0) {
				if (devices[b[0] - '1'].name[f])
					return -1;
				devices[b[0] - '1'].name[f] = at;
			}
	}
	return -1;
}

static int read_values(void)
{
	const u8 *b = part(MARK, 2);
	u32 at, length, name, i, f;

	if (!b || b[0] != 0x4D || b[1] != 0x26)
		return -1;
	for (at = VALUES; (b = part(at, 9)) != NULL || (b = part(at, 5)) != NULL; at += length + 10) {
		if (is_end(b))
			return 0;
		if (!part(at, 9) || b[8] > 2)
			return -1;
		name = two(b + 2) + NAMES;
		length = two(b + 6);
		if (b[0] == 0x7A)
			continue;
		for (i = 0; i < SLOTS; i++)
			for (f = 0; f < FIELDS; f++)
				if (devices[i].name[f] == name) {
					if (known(i, f))
						return -1;
					if (length != fields[f].size || part(at, 9)[8] != fields[f].kind)
						continue; /* no use to us: as if it were missing */
					if (!(b = part(at + 9, length)))
						return -1;
					memcpy(devices[i].value[f], b, length);
					devices[i].at[f] = at + 9;
				}
	}
	return -1;
}

static int read_settings(void)
{
	int r;

	memset(devices, 0, sizeof(devices));
	file.at = file.have = 0;
	if (sysLv2FsOpen(SETTINGS, SYS_O_RDONLY, &file.fd, 0, NULL, 0) != 0)
		return -1;
	r = read_names() == 0 && read_values() == 0 ? 0 : -1;
	sysLv2FsClose(file.fd);
	memset(file.b, 0, sizeof(file.b));
	if (r != 0)
		memset(devices, 0, sizeof(devices));
	return r;
}

static int is_zero(const u8 *b, u32 n)
{
	while (n--)
		if (*b++)
			return 0;
	return 1;
}

/* The type may be missing: then it is a PSP. */
static int is_used(u32 i)
{
	return known(i, MAC) && known(i, ID) && known(i, KEY) && !is_zero(devices[i].value[ID], 16) && !is_zero(devices[i].value[KEY], 16);
}

static int is_free(u32 i)
{
	return known(i, MAC) && known(i, ID) && known(i, KEY) && known(i, TYPE) && is_zero(devices[i].value[ID], 16) && is_zero(devices[i].value[KEY], 16);
}

static char *put_hex(char *to, const u8 *b, u32 n)
{
	static const char digits[] = "0123456789abcdef";

	*to++ = ' ';
	while (n--) {
		*to++ = digits[*b >> 4];
		*to++ = digits[*b++ & 15];
	}
	return to;
}

static void tell(s32 s, const char *text)
{
	netSend(s, text, strlen(text), 0);
}

static void do_list(s32 s, int slots)
{
	char line[128], *end;
	u32 i;

	if (read_settings() != 0) {
		tell(s, "ERROR the settings file cannot be read\n");
		return;
	}
	for (i = 0; i < SLOTS; i++) {
		end = line;
		if (slots)
			end += snprintf(line, 32, "SLOT %u %s", i + 1, is_used(i) ? "used" : is_free(i) ? "free" : "missing");
		else if (is_used(i)) {
			end += snprintf(line, 32, "DEVICE %u %u", i + 1, devices[i].value[TYPE][3]);
			end = put_hex(end, devices[i].value[MAC], 6);
			end = put_hex(end, devices[i].value[ID], 16);
			end = put_hex(end, devices[i].value[KEY], 16);
		} else
			continue;
		*end++ = '\n';
		netSend(s, line, end - line, 0);
	}
	tell(s, "END\n");
	memset(devices, 0, sizeof(devices));
}

/* A whole copy of the settings file on the drive, never over an older one. Its number, or 0. */
static u32 copy_settings(void)
{
	static u8 b[4096] __attribute__((aligned(16)));
	char name[96];
	sysFSStat from, to;
	u64 n, w;
	s32 in, out;
	u32 i;
	int bad = 0;

	for (i = 1; i < 100; i++) {
		snprintf(name, sizeof(name), COPIES "/xRegistry.%u.sys", i);
		if (sysLv2FsStat(name, &to) != 0)
			break;
	}
	if (i == 100 || sysLv2FsOpen(SETTINGS, SYS_O_RDONLY, &in, 0, NULL, 0) != 0)
		return 0;
	if (sysLv2FsOpen(name, SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &out, 0600, NULL, 0) != 0) {
		sysLv2FsClose(in);
		return 0;
	}
	while (!(bad = sysLv2FsRead(in, b, sizeof(b), &n) != 0) && n > 0)
		if ((bad = sysLv2FsWrite(out, b, n, &w) != 0 || w != n))
			break;
	bad |= sysLv2FsFsync(out) != 0;
	bad |= sysLv2FsClose(out) != 0;
	sysLv2FsClose(in);
	memset(b, 0, sizeof(b));
	bad = bad || sysLv2FsStat(SETTINGS, &from) != 0 || sysLv2FsStat(name, &to) != 0 || from.st_size != to.st_size;
	return bad ? 0 : i;
}

/* Writes over what is there, then reads all of it again. 1: it could not even begin. */
static int put_device(u32 slot, u8 now[FIELDS][16])
{
	u64 pos, w;
	u32 f;
	s32 fd;
	int bad = 0;

	if (sysLv2FsOpen(SETTINGS, SYS_O_RDWR, &fd, 0, NULL, 0) != 0)
		return 1;
	for (f = 0; f < FIELDS && !bad; f++)
		bad = sysLv2FsLSeek64(fd, devices[slot].at[f], 0, &pos) != 0 || pos != devices[slot].at[f]
			|| sysLv2FsWrite(fd, now[f], fields[f].size, &w) != 0 || w != fields[f].size;
	bad |= sysLv2FsFsync(fd) != 0;
	bad |= sysLv2FsClose(fd) != 0;
	if (bad || read_settings() != 0)
		return -1;
	for (f = 0; f < FIELDS; f++)
		if (!known(slot, f) || memcmp(devices[slot].value[f], now[f], fields[f].size) != 0)
			return -1;
	return 0;
}

/* `id`: the device that must be in this place; NULL: none. */
static int is_as_expected(u32 slot, const u8 *id)
{
	return id ? is_used(slot) && known(slot, TYPE) && memcmp(id, devices[slot].value[ID], 16) == 0 : is_free(slot);
}

static void change(s32 s, u32 slot, const u8 *id, u8 now[FIELDS][16])
{
	static u8 before[FIELDS][16];
	static u32 at[FIELDS];
	char line[200];
	u32 copy = copy_settings();
	int r;

	if (!copy) {
		tell(s, "ERROR no copy of the settings could be made; nothing was changed\n");
		return;
	}
	/* The copy took a moment and the XMB writes this file too: look again, then write at once. */
	if (read_settings() != 0 || !is_as_expected(slot, id)) {
		tell(s, "ERROR the PS3 changed its settings meanwhile; nothing was changed, try again\n");
		return;
	}
	memcpy(before, devices[slot].value, sizeof(before));
	memcpy(at, devices[slot].at, sizeof(at));
	r = put_device(slot, now);
	/* Back only when the places are still the same: elsewhere it would damage other settings. */
	if (r < 0 && read_settings() == 0 && memcmp(devices[slot].at, at, sizeof(at)) == 0 && put_device(slot, before) == 0)
		r = 1;
	if (r == 0)
		snprintf(line, sizeof(line), "DONE %u " COPIES "/xRegistry.%u.sys\n", slot + 1, copy);
	else if (r == 1)
		snprintf(line, sizeof(line), "ERROR it could not be written; all is as before\n");
	else
		snprintf(line, sizeof(line), "ERROR it could not be written, and maybe a part of it was. If the PS3 has trouble now: recovery menu, "
			 "Restore Default Settings (copy %u)\n", copy);
	tell(s, line);
}

static int read_hex(const char **text, u8 *to, u32 n)
{
	const char *t = *text;

	while (*t == ' ')
		t++;
	while (n--) {
		int high = hex(t[0]), low = high < 0 ? -1 : hex(t[1]);

		if (low < 0)
			return -1;
		*to++ = high << 4 | low;
		t += 2;
	}
	*text = t;
	return *t == ' ' || *t == 0 ? 0 : -1;
}

static void do_pair(s32 s, const char *text)
{
	static u8 now[FIELDS][16];
	u32 i;

	memset(now, 0, sizeof(now));
	if (read_hex(&text, now[MAC], 6) != 0 || read_hex(&text, now[ID], 16) != 0 || read_hex(&text, now[KEY], 16) != 0 || *text
	    || is_zero(now[ID], 16) || is_zero(now[KEY], 16)) {
		tell(s, "ERROR what?\n");
		return;
	}
	if (read_settings() != 0) {
		tell(s, "ERROR the settings file cannot be read; nothing was changed\n");
		return;
	}
	for (i = 0; i < SLOTS && !is_free(i); i++)
		;
	if (i < SLOTS)
		change(s, i, NULL, now);
	else
		tell(s, "ERROR no free place for a device; nothing was changed\n");
	memset(devices, 0, sizeof(devices));
	memset(now, 0, sizeof(now));
}

static void do_unpair(s32 s, const char *text)
{
	static u8 now[FIELDS][16];
	u8 id[16];
	u32 i = text[0] - '1';

	memset(now, 0, sizeof(now));
	if (i >= SLOTS || *++text != ' ' || read_hex(&text, id, 16) != 0 || *text)
		tell(s, "ERROR what?\n");
	else if (read_settings() != 0)
		tell(s, "ERROR the settings file cannot be read; nothing was changed\n");
	else if (!is_as_expected(i, id))
		tell(s, "ERROR that device is not there; nothing was changed\n");
	else
		change(s, i, id, now);
	memset(devices, 0, sizeof(devices));
}

static void talk(vsh_plugin_thread *t, s32 s)
{
	static const char hello[] = "PS3Upload play " VERSION "\n";
	const struct timeval patience = { 10, 0 };
	const s32 on = 1;
	char buffer[512];
	u32 have = 0;

	netSend(s, hello, sizeof(hello) - 1, 0);
	memset(&picture, 0, sizeof(picture));
	/* A computer that stops listening must not hold this for ever. */
	netSetSockOpt(s, SOL_SOCKET, SO_SNDTIMEO, &patience, sizeof(patience));
	netSetSockOpt(s, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on)); /* the end of a picture must not wait */
	wanted = 0;
	calm = menu_is_calm() ? CALM : 0;
	for (;;) {
		int drawing = picture.row < picture.height, r = ready(t, s, drawing ? 0 : 60000);
		char *line = buffer, *end;
		s32 n;

		if (r == 0 && drawing) {
			if (screen_go_on() != 0)
				break;
			if (picture.row >= picture.height && wanted) {
				wanted = 0;
				screen_begin(s);
			}
			continue;
		}
		if (r != 1)
			break;
		n = netRecv(s, buffer + have, sizeof(buffer) - 1 - have, 0);
		if (n <= 0)
			break;
		have += n;
		buffer[have] = 0;
		while ((end = strchr(line, '\n')) != NULL) {
			*end = 0;
			if (strncmp(line, "PAD ", 4) == 0)
				do_pad(line + 4);
			else if (picture.row < picture.height)
				wanted |= strcmp(line, "SCREEN") == 0; /* an answer now would land in the middle of the picture */
			else if (strcmp(line, "SCREEN") == 0)
				screen_begin(s);
			else if (strcmp(line, "PAIRED") == 0)
				do_list(s, 0);
			else if (strcmp(line, "SLOTS") == 0)
				do_list(s, 1);
			else if (strncmp(line, "PAIR ", 5) == 0)
				do_pair(s, line + 5);
			else if (strncmp(line, "UNPAIR ", 7) == 0)
				do_unpair(s, line + 7);
			else
				netSend(s, "ERROR what?\n", 12, 0);
			line = end + 1;
		}
		have = strlen(line);
		if (have >= sizeof(buffer) - 1)
			break;
		memmove(buffer, line, have + 1);
	}
	pad_gone();
}

static int is_private(u32 ip)
{
	return ip >> 24 == 10 || ip >> 20 == 0xAC1 || ip >> 16 == 0xC0A8 || ip >> 16 == 0xA9FE || ip >> 24 == 127;
}

static void run(vsh_plugin_thread *t)
{
	while (!vshPluginShouldStop(t)) {
		struct sockaddr_in a;
		s32 port = netSocket(AF_INET, SOCK_STREAM, 0), on = 1, s;

		memset(&a, 0, sizeof(a));
		a.sin_len = sizeof(a);
		a.sin_family = AF_INET;
		a.sin_port = htons(PORT);
		a.sin_addr.s_addr = htonl(INADDR_ANY);
		if (port >= 0)
			netSetSockOpt(port, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on));
		if (port < 0 || netBind(port, (struct sockaddr *)&a, sizeof(a)) < 0 || netListen(port, 1) < 0) {
			if (port >= 0)
				netClose(port);
			sysUsleep(500 * 1000);
			continue;
		}
		for (;;) {
			int r = ready(t, port, 60000);

			if (r == 0)
				continue;
			if (r < 0)
				break;
			s = take_client(port, &a);
			if (s == NOBODY)
				continue;
			if (s < 0)
				break;
			if (is_private(ntohl(a.sin_addr.s_addr)))
				talk(t, s);
			netClose(s);
		}
		netClose(port);
	}
	pad_gone();
}

int play_start(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	vshPluginThreadStart(&worker, run, 1000, 0x4000, "ps3upload_play");
	return SYS_PRX_RESIDENT;
}

int play_stop(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	vshPluginThreadStop(&worker);
	return SYS_PRX_STOP_OK;
}
