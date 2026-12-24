/* PS3Upload's play plugin, sent only when somebody wants to control the PS3 from the computer. TCP 9142, one
 * computer at a time, one line per command:
 *
 *   PAD b1 b2 ps lx ly rx ry   seven hex bytes: the state of a controller of our own. No answer.
 *   PAIRED                     the devices paired for Remote Play, from the PS3's settings file. Read only:
 *                              "DEVICE <slot> <type> <address> <id> <key>" each, then "END".
 *   PREMO                      the same as the XMB hands it out, one block of a layout not known yet.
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

#define VERSION "0.0.1"
#define PORT 9142
#define STEP_MS 250
#define PAIRED_SIZE 0x4B8

SYS_MODULE_INFO(ps3upload_play, 0, 0, 1);
SYS_MODULE_START(play_start);
SYS_MODULE_STOP(play_stop);

u64 vsh_call(u32 function, u64 a, u64 b);
u32 xsetting_premo(void);
#ifdef SHIM_H /* the tests: an address there does not fit in 32 bits */
u32 *fake_premo_table(void);
#define PREMO_TABLE() fake_premo_table()
#else
#define PREMO_TABLE() ((u32 *)(unsigned long)xsetting_premo())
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

static int pad_connect(void)
{
	static u8 data[0x114];
	s32 port;

	if (pad >= 0)
		return 0;
	/* As webMAN MOD does it: every ability, then also into games. */
	{ lv2syscall4(574, (u64)(unsigned long)data, (u64)(unsigned long)&pad, 5, 0xFFFF << 1); (void)p1; }
	sysUsleep(500 * 1000);
	if (pad < 0)
		return -1;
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
	ioPadLddUnregisterController(pad);
	pad = -1;
}

/* ---- the connection ----------------------------------------------------------------------------- */

static int ready(vsh_plugin_thread *t, s32 s, u32 ms)
{
	u32 waited;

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
	pad_state(&d, state);
	ioPadLddDataInsert(pad, &d);
}

static void do_premo(s32 s)
{
	static u8 record[PAIRED_SIZE + 64] __attribute__((aligned(16)));
	static char line[8 + 2 * PAIRED_SIZE + 2];
	static const char digits[] = "0123456789abcdef";
	u32 *table = PREMO_TABLE(), i, n;
	u64 r;

	memset(record, 0, sizeof(record));
	if (!table) {
		netSend(s, "ERROR no table\n", 15, 0);
		return;
	}
	r = vsh_call(table[1], (u64)(unsigned long)record, 0);
	if ((u32)r != 0) {
		n = snprintf(line, 64, "ERROR 0x%08x\n", (u32)r);
		netSend(s, line, n, 0);
		return;
	}
	memcpy(line, "PREMO ", 6);
	for (i = 0, n = 6; i < PAIRED_SIZE; i++) {
		line[n++] = digits[record[i] >> 4];
		line[n++] = digits[record[i] & 15];
	}
	line[n++] = '\n';
	netSend(s, line, n, 0);
	memset(record, 0, sizeof(record));
	memset(line, 0, sizeof(line));
}

/* The settings file: names in its first half, values in the second. A value has the place of its name,
 * counted from 0x10, then a length (with an end byte for text) and a type. Found as PS3HEN finds an
 * account's number: by looking at every place, because how entries are packed is not certain. Only what
 * belongs to Remote Play leaves the PS3; the file has accounts in it too. */
#define SETTINGS "/dev_flash2/etc/xRegistry.sys"
#define VALUES 0x10000
#define SLOTS 8
#define OVERLAP 48

enum { MAC, ID, KEY, TYPE, FIELDS };
static const struct { const char *name; u8 size, kind; } fields[FIELDS] = {
	{ "macAddress", 6, 2 }, { "id", 16, 2 }, { "key", 16, 2 }, { "keyType", 4, 1 },
};
static struct { u16 at[FIELDS]; u8 found, value[FIELDS][16]; } devices[SLOTS];

/* b has OVERLAP bytes from place `at` of the file on. */
static void look(const u8 *b, u32 at)
{
	static const char start[] = "/setting/premo/psp0";
	u32 i, f, length;

	if (at < VALUES) {
		if (at < 0x15 || memcmp(b, start, sizeof(start) - 1) != 0)
			return;
		b += sizeof(start) - 1;
		if (b[0] < '1' || b[0] > '0' + SLOTS || b[1] != '/')
			return;
		for (f = 0; f < FIELDS; f++)
			if (memcmp(b + 2, fields[f].name, strlen(fields[f].name) + 1) == 0)
				devices[b[0] - '1'].at[f] = at - 0x15;
		return;
	}
	length = b[4] << 8 | b[5];
	for (i = 0; i < SLOTS; i++)
		for (f = 0; f < FIELDS; f++)
			if (devices[i].at[f] && (b[0] << 8 | b[1]) == devices[i].at[f] && b[6] == fields[f].kind
			    && (length == fields[f].size || length == fields[f].size + 1u)
			    && !(devices[i].found & 1 << f)) {
				memcpy(devices[i].value[f], b + 7, fields[f].size);
				devices[i].found |= 1 << f;
			}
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

static void do_paired(s32 s)
{
	static u8 b[4096 + OVERLAP] __attribute__((aligned(16)));
	char line[128], *end;
	u32 at = 0, have = 0, i;
	u64 n;
	s32 fd;

	memset(devices, 0, sizeof(devices));
	if (sysLv2FsOpen(SETTINGS, SYS_O_RDONLY, &fd, 0, NULL, 0) != 0) {
		netSend(s, "ERROR the settings file cannot be opened\n", 41, 0);
		return;
	}
	while (sysLv2FsRead(fd, b + have, 4096, &n) == 0 && n > 0) {
		have += n;
		for (i = 0; i + OVERLAP <= have; i++)
			look(b + i, at + i);
		memmove(b, b + i, have - i);
		at += i;
		have -= i;
	}
	memset(b + have, 0, OVERLAP);
	for (i = 0; i < have; i++)
		look(b + i, at + i);
	sysLv2FsClose(fd);
	for (i = 0; i < SLOTS; i++) {
		if ((devices[i].found & 7) != 7) /* the type may be missing */
			continue;
		end = line + snprintf(line, 32, "DEVICE %u %u", i + 1, devices[i].value[TYPE][3]);
		end = put_hex(end, devices[i].value[MAC], 6);
		end = put_hex(end, devices[i].value[ID], 16);
		end = put_hex(end, devices[i].value[KEY], 16);
		*end++ = '\n';
		netSend(s, line, end - line, 0);
	}
	netSend(s, "END\n", 4, 0);
	memset(b, 0, sizeof(b));
	memset(devices, 0, sizeof(devices));
}

static void talk(vsh_plugin_thread *t, s32 s)
{
	static const char hello[] = "PS3Upload play " VERSION "\n";
	char buffer[512];
	u32 have = 0;

	netSend(s, hello, sizeof(hello) - 1, 0);
	while (ready(t, s, 60000) == 1) {
		char *line = buffer, *end;
		s32 n = netRecv(s, buffer + have, sizeof(buffer) - 1 - have, 0);

		if (n <= 0)
			break;
		have += n;
		buffer[have] = 0;
		while ((end = strchr(line, '\n')) != NULL) {
			*end = 0;
			if (strncmp(line, "PAD ", 4) == 0)
				do_pad(line + 4);
			else if (strcmp(line, "PAIRED") == 0)
				do_paired(s);
			else if (strcmp(line, "PREMO") == 0)
				do_premo(s);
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
		socklen_t length = sizeof(a);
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
			memset(&a, 0, sizeof(a));
			length = sizeof(a);
			s = netAccept(port, (struct sockaddr *)&a, &length);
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
