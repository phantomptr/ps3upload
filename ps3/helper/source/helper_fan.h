/* The fan: XFAN, and looking after it while somebody chose something. Part of main.c. Who should have it is
 * decided in common/fan.h. The choice is kept on the PS3 and taken up again whenever the helper starts. */
#include "fan.h"

#define FAN_FILE "/dev_hdd0/tmp/ps3upload/fan.txt"
/* Cobra begins 5 seconds after it was told to. Told something else before that, it would begin all the same, or not at
 * all (fan_control.c). */
#define FAN_SETTLES 7
/* When a game starts or ends the fan is left alone for so many looks, as webMAN MOD does for 15 seconds. */
#define FAN_PAUSE FAN_TICKS(20)

static fan_state fan;
static volatile s32 fan_lock;
/* When Cobra was told to begin. */
static u32 fan_told;

/* 0: it was read. Who has it: 1 is the PS3, 2 a program. */
static int fan_read(u8 *mode, u8 *speed)
{
	/* The kernel writes one byte into each; room for more costs nothing. */
	u8 status[8] = { 0 }, who[8] = { 0 }, fast[8] = { 0 }, more[8] = { 0 };

	lv2syscall5(409, 0, (u64)(unsigned long)status, (u64)(unsigned long)who, (u64)(unsigned long)fast, (u64)(unsigned long)more);
	*mode = who[0];
	*speed = fast[0];
	return (s32)p1 == 0 ? 0 : -1;
}

static u8 degrees(int of)
{
	u32 raw[2] = { 0, 0 };

	lv2syscall2(383, of, (u64)(unsigned long)raw);
	return (s32)p1 == 0 ? raw[0] >> 24 : 0;
}

static u8 warmest_chip(void)
{
	u8 cpu = degrees(0), rsx = degrees(1);

	return cpu > rsx ? cpu : rsx;
}

/* Cobra's PS3MAPI: 1 is the PS3 itself, 2 to 5 are 60, 65, 70 and 75 degrees. */
static void fan_tell(u8 keep)
{
	u8 mode = 0, speed = 0, warm = keep ? warmest_chip() : 0;

	fan_read(&mode, &speed);
	{ lv2syscall3(8, 0x7777, 0x2235, keep ? (keep - 50) / 5 : 1); (void)p1; }
	if (!keep)
		return;
	fan_told = care_time;
	/* It starts with 40 % and looks at nothing for 10 seconds. A PS3 that needed more keeps what it had, and a hot one gets
	 * all: only for that time, for Cobra's control comes whatever becomes of us. */
	if (warm >= 76)
		speed = 0xF8;
	if (speed > 0x68) {
		lv2syscall3(389, 0, 2, speed);
		(void)p1;
	}
}

static int fan_settles(void)
{
	return fan_told && care_time - fan_told < FAN_SETTLES;
}

static int fan_save(int choice)
{
	s32 r;

	if (choice)
		return write_small(FAN_FILE, fan_choices[choice].name);
	r = sysLv2FsUnlink(FAN_FILE);
	return r == 0 || r == BOOT_NO_FILE ? 0 : -1;
}

/* At the start: what was chosen before. */
static void fan_go_on(void)
{
	char name[16];
	int choice = read_small(FAN_FILE, name, sizeof(name)) == 0 ? fan_find(name) : 0;
	u8 mode = 0, speed = 0;

	while (__sync_lock_test_and_set(&fan_lock, 1))
		sysUsleep(20 * 1000);
	/* A helper before this one, or before a restart, may have left it with Cobra: that goes on, and is told again only
	 * when it turns out that nobody is there. */
	if (choice > 0 && !fan.choice)
		fan_begin(&fan, choice, fan_read(&mode, &speed) == 0 && mode == 2 ? fan_choices[choice].keep : 0);
	__sync_lock_release(&fan_lock);
}

static void fan_look(void)
{
	static u32 last_mode, pause;
	u32 now;
	u8 mode = 0, speed = 0;
	int what;

	if (!(fan.choice || (fan.given && fan.given <= FAN_TICKS(20))))
		return; /* nobody chose anything: nothing is looked at */
	if (__sync_lock_test_and_set(&fan_lock, 1))
		return; /* somebody chooses just now */
	now = vshmain_get_running_mode();
	if (now != last_mode)
		pause = FAN_PAUSE;
	last_mode = now;
	if (pause) {
		pause--;
	} else if (!fan_settles() && fan_read(&mode, &speed) == 0) {
		what = fan_think(&fan, warmest_chip(), speed, mode != 1);
		if (what != FAN_LEAVE) {
			try_begin();
			fan_tell(what == FAN_TAKE ? fan.keep : 0);
		}
	}
	__sync_lock_release(&fan_lock);
}

/* Before the PS3 restarts or turns off: a speed that a program set could stay. */
static void fan_leave(void)
{
	if (!fan.keep)
		return;
	fan_tell(0);
	sysUsleep(500 * 1000);
	fan_tell(0); /* Cobra may have been about to set one */
}

static void do_fan(session *c, const char *what)
{
	int choice = fan_find(what), i;
	u8 mode = 0, speed = 0;

	if (choice < 0) {
		say(c, "501 auto, 60, 65, 70, 75, quiet, balanced or cool");
		return;
	}
	while (__sync_lock_test_and_set(&fan_lock, 1))
		sysUsleep(20 * 1000);
	for (i = 0; i < 40 && fan_settles() && !leaving; i++)
		sysUsleep(250 * 1000);
	if (leaving) { /* the seconds are not counted any more */
		__sync_lock_release(&fan_lock);
		say(c, "550 PS3Upload is being renewed on the PS3. Try again");
		return;
	}
	/* Also the smart ones begin with Cobra's control: only then it is certain that it can be done here. */
	fan_tell(fan_choices[choice].keep);
	sysUsleep(200 * 1000);
	/* What Cobra answers says nothing; the PS3 itself says who has the fan. */
	if (fan_read(&mode, &speed) != 0 || mode != (choice ? 2 : 1)) {
		if (!choice) {
			fan_begin(&fan, 0, 0);
			fan_save(0);
		}
		say(c, "550 This PS3 does not let PS3Upload set its fan (Cobra 8.4 or newer can)");
	} else {
		fan_begin(&fan, choice, fan_choices[choice].keep);
		fan.given = !choice;
		care_ended = 0;
		say(c, fan_save(choice) == 0 ? "200 %s" : "200 %s unsaved", what);
	}
	__sync_lock_release(&fan_lock);
}
