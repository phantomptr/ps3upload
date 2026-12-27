/* Our loader's line in the PS3's list of plugins to start at boot (Cobra and HEN read the same file). Other
 * people's lines stay as they are, and the new list takes the old one's place only when it is complete. */
#ifndef PS3UPLOAD_BOOT_H
#define PS3UPLOAD_BOOT_H

#include <string.h>
#include <ppu-types.h>
#include <sys/file.h>

#define BOOT_LIST "/dev_hdd0/boot_plugins.txt"
/* Room to work in: helper and loader must agree, or one puts a line in that the other cannot take out. */
#define BOOT_SIZE (16 * 1024)
#define BOOT_NO_FILE ((s32)0x80010006)
#define BOOT_LOADER "/dev_hdd0/game/PSUP00001/USRDIR/loader.sprx"

/* Reads the list into `list`: its length, or -1. No file is an empty list. */
static inline s32 boot_read(char *list, u32 size)
{
	sysFSStat st;
	u64 length = 0;
	s32 fd, r;

	r = sysLv2FsStat(BOOT_LIST, &st);
	if (r == BOOT_NO_FILE && sysLv2FsStat(BOOT_LIST ".old", &st) == 0 && sysLv2FsStat(BOOT_LIST ".new", &st) == 0) {
		/* The power went between boot_set's two renames: the new list is complete. */
		if (sysLv2FsRename(BOOT_LIST ".new", BOOT_LIST) != 0)
			return -1;
		r = sysLv2FsStat(BOOT_LIST, &st);
	}
	if (r != 0)
		return r == BOOT_NO_FILE ? 0 : -1;
	/* Room for our line must be left. */
	if ((u64)st.st_size + sizeof(BOOT_LOADER) + 1 > size || sysLv2FsOpen(BOOT_LIST, SYS_O_RDONLY, &fd, 0, NULL, 0) != 0)
		return -1;
	r = sysLv2FsRead(fd, list, st.st_size, &length);
	sysLv2FsClose(fd);
	return r != 0 || length != (u64)st.st_size ? -1 : (s32)length;
}

/* Where our line starts, or -1. */
static inline s32 boot_find(const char *list, u32 length)
{
	u32 at = 0, size = sizeof(BOOT_LOADER) - 1;

	while (at < length) {
		u32 end = at;

		while (end < length && list[end] != '\n')
			end++;
		if (end - at >= size && memcmp(list + at, BOOT_LOADER, size) == 0 && (end - at == size || list[at + size] == '\r'))
			return at;
		at = end + 1;
	}
	return -1;
}

/* 1: we start with the PS3; 0: not; -1: the list cannot be read. `list` is only room to work in. */
static inline int boot_get(char *list, u32 size)
{
	s32 length = boot_read(list, size);

	return length < 0 ? -1 : boot_find(list, length) >= 0;
}

/* Puts our line in or takes it out. Answers like boot_get, for what is true afterwards. */
static inline int boot_set(int on, char *list, u32 size)
{
	s32 length = boot_read(list, size), at, fd, r;
	u64 wrote = 0;
	sysFSStat st;

	if (length < 0)
		return -1;
	at = boot_find(list, length);
	if (on == (at >= 0))
		return on;
	if (on) {
		if (length > 0 && list[length - 1] != '\n')
			list[length++] = '\n';
		memcpy(list + length, BOOT_LOADER "\n", sizeof(BOOT_LOADER));
		length += sizeof(BOOT_LOADER);
	} else {
		s32 end = at;

		while (end < length && list[end] != '\n')
			end++;
		if (end < length)
			end++;
		memmove(list + at, list + end, length - end);
		length -= end - at;
	}
	if (sysLv2FsOpen(BOOT_LIST ".new", SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &fd, 0666, NULL, 0) != 0)
		return -1;
	r = length ? sysLv2FsWrite(fd, list, length, &wrote) : 0;
	if (sysLv2FsFsync(fd) != 0)
		r = -1;
	if (sysLv2FsClose(fd) != 0 || r != 0 || wrote != (u64)length) {
		/* Half of a list must not be taken for a whole one later. */
		sysLv2FsUnlink(BOOT_LIST ".new");
		return -1;
	}
	/* Without a list the one put aside is the only copy of other people's lines. */
	if (sysLv2FsStat(BOOT_LIST, &st) == 0) {
		sysLv2FsUnlink(BOOT_LIST ".old");
		sysLv2FsRename(BOOT_LIST, BOOT_LIST ".old");
	}
	if (sysLv2FsRename(BOOT_LIST ".new", BOOT_LIST) != 0) {
		sysLv2FsRename(BOOT_LIST ".old", BOOT_LIST);
		return -1;
	}
	return on;
}

/* After a bad start: out, whatever it takes. When the list cannot be written (a full drive), all of it is put
 * aside, which needs no room; without a list the PS3 starts no plugins. 0, or -1. */
static inline int boot_out(char *list, u32 size)
{
	if (boot_set(0, list, size) == 0)
		return 0;
	sysLv2FsUnlink(BOOT_LIST ".old");
	return sysLv2FsRename(BOOT_LIST, BOOT_LIST ".old") == 0 ? 0 : -1;
}

#endif
