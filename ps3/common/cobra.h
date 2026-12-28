/* Cobra's system call 8: loading and unloading plugins of the XMB (VSH). Numbers from Cobra 8.5's
 * stage2/syscall8.h and ps3mapi_core.h. */
#ifndef PS3UPLOAD_COBRA_H
#define PS3UPLOAD_COBRA_H

#include <string.h>
#include <ppu-lv2.h>
#include <ppu-types.h>

#define COBRA_FIRST_SLOT 1
#define COBRA_LAST_SLOT 6
/* What Cobra answers for a slot that is taken. */
#define COBRA_SLOT_TAKEN ((s32)0x80010011)

/* Addresses fit in 32 bits; Cobra ignores the rest. */
#define COBRA_PTR(p) ((u64)(unsigned long)(p))

/* What was chosen for the fan, by our helper. */
#define FAN_FILE "/dev_hdd0/tmp/ps3upload/fan.txt"

/* 0: it was read. Who has the fan: 1 is the PS3, 2 a program. */
static inline int fan_read(u8 *mode, u8 *speed)
{
	/* The kernel writes one byte into each; room for more costs nothing. */
	u8 status[8] = { 0 }, who[8] = { 0 }, fast[8] = { 0 }, more[8] = { 0 };

	lv2syscall5(409, 0, COBRA_PTR(status), COBRA_PTR(who), COBRA_PTR(fast), COBRA_PTR(more));
	*mode = who[0];
	*speed = fast[0];
	return (s32)p1 == 0 ? 0 : -1;
}

/* PS3MAPI: 1 is the PS3 itself, 2 to 5 are Cobra's control for 60, 65, 70 and 75 degrees. */
static inline void cobra_fan(u8 mode)
{
	lv2syscall3(8, 0x7777, 0x2235, mode);
	(void)p1;
}

static inline s32 cobra_load_plugin(u32 slot, const char *path)
{
	lv2syscall5(8, 0x1EE7, slot, COBRA_PTR(path), 0, 0);
	return_to_user_prog(s32);
}

static inline s32 cobra_unload_plugin(u32 slot)
{
	lv2syscall2(8, 0x364F, slot);
	return_to_user_prog(s32);
}

static inline s32 cobra_plugin_info(u32 slot, char *name, char *path)
{
	lv2syscall5(8, 0x7777, 0x0047, slot, COBRA_PTR(name), COBRA_PTR(path));
	return_to_user_prog(s32);
}

/* The slot of the plugin that was loaded from `path`, or 0. */
static inline u32 cobra_find_plugin(const char *path)
{
	char name[64], file[512]; /* not static: two threads may ask */
	u32 slot;

	for (slot = COBRA_FIRST_SLOT; slot <= COBRA_LAST_SLOT; slot++) {
		memset(name, 0, sizeof(name));
		memset(file, 0, sizeof(file));
		if (cobra_plugin_info(slot, name, file) == 0 && strcmp(file, path) == 0)
			return slot;
	}
	return 0;
}

/* Loads into the last free slot (webMAN and others take the first ones). The slot, or 0 with the
 * reason in `error`. */
static inline u32 cobra_load_into_free_slot(const char *path, s32 *error)
{
	u32 slot;

	for (slot = COBRA_LAST_SLOT; slot >= COBRA_FIRST_SLOT; slot--) {
		*error = cobra_load_plugin(slot, path);
		if (*error == 0)
			return slot;
		if (*error != COBRA_SLOT_TAKEN)
			return 0;
	}
	return 0;
}

#endif
