/* What the helper does by itself: it looks after the fan and a lost clock, when somebody chose that. Part of main.c.
 *
 * It then also starts with the PS3 (the loader does that), so what freezes the PS3 would do so at every start. So the
 * first thing it does by itself after a start is noted on the drive before, and the note goes when the PS3 is still there
 * half a minute later. Found at the next start, everything of this is off, until somebody chooses it again. */

#define TRYING "/dev_hdd0/tmp/ps3upload/trying"

/* Seconds since the start, as this thread counts them. */
static volatile u32 care_time = 1;
static u32 tried;
/* The last start went wrong, and all of this was turned off. */
static volatile s32 care_ended;

static int read_small(const char *path, char *text, u32 size)
{
	u64 got = 0;
	s32 fd, r;

	memset(text, 0, size);
	if (sysLv2FsOpen(path, SYS_O_RDONLY, &fd, 0, NULL, 0) != 0)
		return -1;
	r = sysLv2FsRead(fd, text, size - 1, &got);
	sysLv2FsClose(fd);
	return r;
}

/* On the drive before this returns. */
static int write_small(const char *path, const char *text)
{
	u64 wrote = 0;
	s32 fd, r;

	sysLv2FsMkdir("/dev_hdd0/tmp/ps3upload", 0777);
	if (sysLv2FsOpen(path, SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &fd, 0666, NULL, 0) != 0)
		return -1;
	r = sysLv2FsWrite(fd, text, strlen(text), &wrote);
	if (sysLv2FsFsync(fd) != 0)
		r = -1;
	return sysLv2FsClose(fd) != 0 || r != 0 || wrote != strlen(text) ? -1 : 0;
}

static void try_begin(void)
{
	if (tried)
		return;
	write_small(TRYING, "1");
	tried = care_time;
}

#include "helper_fan.h"
#include "helper_clock.h"

static vsh_plugin_thread carer;

static void take_care(vsh_plugin_thread *t)
{
	sysFSStat st;
	int noted = 1;

	if (sysLv2FsStat(TRYING, &st) == 0) {
		u8 mode = 0, speed = 0;

		/* Without a choice nobody below looks at it, and a speed that a program set would stay. */
		if (fan_read(&mode, &speed) == 0 && mode == 2)
			fan_back();
		fan_save(0);
		sysLv2FsUnlink(CLOCK_FILE);
		sysLv2FsUnlink(TRYING);
		care_ended = 1;
	}
	fan_go_on();
	clock_load();
	while (!vshPluginShouldStop(t)) {
		sysUsleep(1000 * 1000);
		care_time++;
		if (care_time % FAN_TICK == 0)
			fan_look();
		clock_look(care_time);
		if (tried && noted && care_time - tried > 30) {
			sysLv2FsUnlink(TRYING);
			noted = 0;
		}
	}
	if (tried && noted)
		sysLv2FsUnlink(TRYING); /* stopped in good order */
}
