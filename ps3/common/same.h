/* Which loader runs: it writes down the size and the time of its own file while it serves. When the app is opened
 * again and one serves, it is left alone: stopping and loading it under a menu that is busy with the app is a risk
 * that buys nothing. A newer file takes its place in a quiet menu (the helper's XLOADER). */
#pragma once

#include <string.h>
#include <sys/file.h>

#include "boot.h"

#define RUNNING "/dev_hdd0/tmp/ps3upload/running"
/* The app was opened again: the loader says once more that it is ready. */
#define AGAIN "/dev_hdd0/tmp/ps3upload/again"

/* Our helper, put here by PS3Upload when it has something to do without a computer: the loader starts it by itself. */
#define KEPT "/dev_hdd0/tmp/ps3upload/helper.sprx"

typedef struct { u64 size, time; } loader_file;

static inline int loader_file_now(loader_file *f)
{
	sysFSStat st;

	memset(f, 0, sizeof(*f));
	if (sysLv2FsStat(BOOT_LOADER, &st) != 0)
		return -1;
	f->size = st.st_size;
	f->time = st.st_mtime;
	return 0;
}

static inline int write_whole(const char *path, const void *data, u32 size)
{
	u64 done = 0;
	s32 fd, r;

	if (sysLv2FsOpen(path, SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &fd, 0666, NULL, 0) != 0)
		return -1;
	r = size ? sysLv2FsWrite(fd, data, size, &done) : 0;
	sysLv2FsClose(fd);
	return r != 0 || done != size ? -1 : 0;
}

/* Whether the loader that runs is the file that is there. */
static inline int same_runs(void)
{
	loader_file now, then;
	u64 got = 0;
	s32 fd, r;

	if (loader_file_now(&now) != 0 || sysLv2FsOpen(RUNNING, SYS_O_RDONLY, &fd, 0, NULL, 0) != 0)
		return 0;
	r = sysLv2FsRead(fd, &then, sizeof(then), &got);
	sysLv2FsClose(fd);
	return r == 0 && got == sizeof(then) && memcmp(&now, &then, sizeof(now)) == 0;
}
