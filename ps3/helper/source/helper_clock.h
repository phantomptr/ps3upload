/* The PS3's clock: XCLOCK, and setting it by itself when the PS3 lost it. Part of main.c.
 *
 * It counts in the time of the world (UTC), and the PS3 shows it with its time zone and summer time added. What we set
 * holds as long as the PS3 runs: at its next start it goes by its clock chip and by the difference it wrote into its
 * settings itself, and neither do we touch. */
#include "sntp.h"

#define CLOCK_FILE "/dev_hdd0/tmp/ps3upload/clock.txt"
/* 2026-12-24. A PS3 that says it is earlier has lost its clock: this program was not there yet. Raise it now and then. */
#define NOT_BEFORE 1798070400ull
#define YEARS(n) ((n) * 31557600ull)

/* Whether it sets a lost clock by itself; how many minutes less than the real UTC it then has to be, because the PS3's
 * time zone or summer time is not set as it should be; and whether it did so since it started. */
static volatile s32 clock_itself, clock_lead, clock_mended;

/* The PS3's time zone and summer time, in minutes. 0: known. */
static int zone_read(s32 *zone, s32 *summer)
{
	/* Two numbers of 32 bits; room for more costs nothing. */
	s32 a[2] __attribute__((aligned(8))) = { 0x7FFFFFFF, 0 }, b[2] __attribute__((aligned(8))) = { 0x7FFFFFFF, 0 };

	lv2syscall2(144, (u64)(unsigned long)a, (u64)(unsigned long)b);
	*zone = a[0];
	*summer = b[0];
	return (s32)p1 == 0 && a[0] >= -840 && a[0] <= 840 && b[0] >= -120 && b[0] <= 120 ? 0 : -1;
}

static u64 clock_now(void)
{
	u64 now = 0, part = 0;

	sysGetCurrentTime(&now, &part);
	return now;
}

static int clock_is_lost(void)
{
	u64 now = clock_now();

	return now < NOT_BEFORE - 86400 * 2 || now > NOT_BEFORE + YEARS(20);
}

/* 0 when the PS3 has that time then. */
static s32 clock_set(u64 to)
{
	s32 r = sysSetCurrentTime(to, 0);
	u64 now = clock_now();

	return r != 0 ? r : now < to || now > to + 2 ? -1 : 0;
}

/* Asks one server and waits a second at most. By number, as Google and Cloudflare publish theirs: looking a name up can
 * hold a thread for a long time while the network is not up yet. */
static u64 sntp_ask(u32 server)
{
	struct sockaddr_in to, from;
	socklen_t length = sizeof(from);
	u8 out[SNTP_SIZE], in[128];
	struct pollfd p;
	u64 now = 0;
	s32 s = netSocket(AF_INET, SOCK_DGRAM, 0), n;

	if (s < 0)
		return 0;
	sntp_request(out, steady_seconds() << 32 ^ clock_now() * 2654435761u ^ (u64)(unsigned long)out);
	memset(&to, 0, sizeof(to));
	memset(&from, 0, sizeof(from));
	to.sin_len = sizeof(to);
	to.sin_family = AF_INET;
	to.sin_port = htons(123);
	to.sin_addr.s_addr = htonl(server);
	p.fd = s;
	p.events = POLLIN;
	p.revents = 0;
	if (netSendTo(s, out, sizeof(out), 0, (struct sockaddr *)&to, sizeof(to)) == (s32)sizeof(out) && netPoll(&p, 1, 1000) > 0) {
		n = netRecvFrom(s, in, sizeof(in), 0, (struct sockaddr *)&from, &length);
		if (n > 0 && from.sin_addr.s_addr == to.sin_addr.s_addr && from.sin_port == to.sin_port)
			now = sntp_answer(in, n, out);
	}
	netClose(s);
	return now >= NOT_BEFORE && now < NOT_BEFORE + YEARS(20) ? now : 0;
}

/* The time that two servers agree about, or 0: one alone may be wrong. */
static u64 time_of_the_network(void)
{
	static const u32 servers[] = { 0xD8EF2300 /* time1.google.com */, 0xA29FC801 /* time.cloudflare.com */, 0xD8EF2304, 0xA29FC87B };
	u64 said[4], at[4];
	int i, k, n = 0;

	for (i = 0; i < 4; i++) {
		u64 now = sntp_ask(servers[i]), here = steady_seconds();

		if (!now)
			continue;
		for (k = 0; k < n; k++) {
			u64 other = said[k] + (here - at[k]);

			if (now <= other + 2 && other <= now + 2)
				return now;
		}
		said[n] = now;
		at[n++] = here;
	}
	return 0;
}

static s32 signed_number(char *text)
{
	int minus = *text == '-';
	s32 v;

	text += minus;
	v = (s32)take_number(&text);
	return *text ? 0x7FFFFFFF : minus ? -v : v;
}

static void clock_load(void)
{
	char text[16];
	s32 lead;

	if (read_small(CLOCK_FILE, text, sizeof(text)) != 0 || strncmp(text, "on ", 3) != 0)
		return;
	lead = signed_number(text + 3);
	clock_lead = lead >= -1560 && lead <= 1560 ? lead : 0;
	clock_itself = 1;
}

/* Now and then, off the menu's threads: a PS3 that lost its clock asks the network. Nothing at all happens to one that is
 * only a little wrong. */
static void clock_look(u32 time)
{
	static u32 next = 20, tries;
	u64 now;

	if (!clock_itself || time < next)
		return;
	next = time + 30;
	if (!clock_is_lost())
		return;
	if (!menu_is_calm())
		return;
	if (tries++ > 20) /* no way to the network: less often */
		next = time + 300;
	now = time_of_the_network();
	if (!now || !menu_is_calm())
		return;
	try_begin();
	if (clock_set(now - clock_lead * 60) != 0)
		return;
	clock_mended = 1;
	tries = 0;
	vshNotify("PS3Upload set the clock: the PS3 had lost the time.");
}

static void do_clock(session *c, char *what)
{
	u64 to, rtc[2] = { 0, 0 };
	s32 zone, summer, r;
	char a[24], b[24], text[24];

	if (strncmp(what, "set ", 4) == 0) {
		what += 4;
		to = take_number(&what);
		if (*what || to < 1577836800 || to >= 4102444800) { /* 2020 to 2100 */
			say(c, "501 set <seconds since 1970>");
			return;
		}
		/* A game may count by it. */
		if (!menu_is_calm()) {
			say(c, "550 The PS3 is not in its menu, or it installs something");
			return;
		}
		if ((r = clock_set(to)) != 0) {
			say(c, "550 The PS3 did not take the time (0x%08x)", (u32)r);
			return;
		}
	} else if (strncmp(what, "auto on ", 8) == 0) {
		r = signed_number(what + 8);
		if (r < -1560 || r > 1560) {
			say(c, "501 auto on <minutes>");
			return;
		}
		snprintf(text, sizeof(text), "on %d", r);
		if (write_small(CLOCK_FILE, text) != 0) {
			say(c, "452 The drive is full or did not take it");
			return;
		}
		clock_lead = r;
		clock_itself = 1;
		care_ended = 0;
	} else if (strcmp(what, "auto off") == 0) {
		clock_itself = 0;
		sysLv2FsUnlink(CLOCK_FILE);
	} else if (strcmp(what, "net") == 0) { /* only asks */
		to = time_of_the_network();
		if (to)
			say(c, "200 net=%s time=%s", number(to, a), number(clock_now(), b));
		else
			say(c, "550 No time server answered");
		return;
	} else if (strcmp(what, "ask") != 0) {
		say(c, "501 ask, net, set <seconds since 1970>, auto on <minutes> or auto off");
		return;
	}
	{ lv2syscall1(119, (u64)(unsigned long)rtc); (void)p1; } /* what the clock chip has */
	if (zone_read(&zone, &summer) != 0)
		say(c, "200 time=%s chip=%s", number(clock_now(), a), number(rtc[0], b));
	else
		say(c, "200 time=%s chip=%s zone=%d summer=%d", number(clock_now(), a), number(rtc[0], b), zone, summer);
}
