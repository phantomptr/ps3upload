/* Disc images and mapped paths: Cobra's system call 8, which PS3HEN's payload answers too. Numbers and the order of the
 * steps from Cobra 8.5 (stage2/storage_ext.c) and its library (cobra.c). The kernel reads 32-bit addresses. */
#pragma once

#include "cobra.h"

#ifndef NARROW
#define NARROW(p) ((u32)COBRA_PTR(p))
#endif
#define DISC_PARTS 32
#define DISC_TRACKS 99
#define DISC_PLACE "/dev_bdvd"
/* The XMB puts the disc's picture here when it knows the disc. */
#define DISC_ICON "/dev_hdd0/tmp/game/ICON0.PNG"
#define DISC_DRIVE 0x101000000000006ULL

enum { DISC_NONE, DISC_PS3, DISC_PS2_DVD, DISC_PS2_CD, DISC_PS1, DISC_BD, DISC_DVD, DISC_KINDS };

typedef struct { u32 size, kind; char path[0x420]; } disc_state;
typedef struct { u8 zero, control, number, zero2; u32 start; } disc_track;

/* What is really in the drive, and what the PS3 thinks is in it; 0 is nothing. */
static inline void disc_types(u32 *real, u32 *seen)
{
	u32 type[3] __attribute__((aligned(16))) = { 0, 0, 0 };

	{ lv2syscall4(8, 0x7020, COBRA_PTR(&type[0]), COBRA_PTR(&type[1]), COBRA_PTR(&type[2])); (void)p1; }
	*real = type[0];
	*seen = type[1];
}

static inline s32 disc_event(u64 event, u64 what)
{
	lv2syscall4(8, 0x7022, event, what, DISC_DRIVE);
	return_to_user_prog(s32);
}

/* The image that is loaded: its kind, and its (first) file in s->path. */
static inline u32 disc_loaded(disc_state *s)
{
	s32 r;

	memset(s, 0, sizeof(*s));
	s->size = sizeof(*s);
	{
		lv2syscall2(8, 0x7023, COBRA_PTR(s));
		r = (s32)p1;
	}
	return r == 0 && s->kind < DISC_KINDS ? s->kind : DISC_NONE;
}

static inline s32 disc_put_away(void)
{
	lv2syscall1(8, 0x702C);
	return_to_user_prog(s32);
}

/* `files`: addresses of the names of its parts. */
static inline s32 disc_load(u32 kind, const u32 *files, u32 parts, const disc_track *tracks, u32 count)
{
	if (kind == DISC_PS1) {
		lv2syscall4(8, 0x7027, files[0], count, COBRA_PTR(tracks));
		return_to_user_prog(s32);
	} else if (kind == DISC_PS2_DVD) {
		lv2syscall5(8, 0x7028, parts, COBRA_PTR(files), count, COBRA_PTR(tracks));
		return_to_user_prog(s32);
	} else {
		lv2syscall3(8, kind == DISC_PS3 ? 0x7024 : kind == DISC_BD ? 0x7026 : 0x7025, parts, COBRA_PTR(files));
		return_to_user_prog(s32);
	}
}

/* From now on `from` is found at `to`; NULL: at its own place again. */
static inline s32 cobra_map_path(const char *from, const char *to)
{
	u32 was[1] __attribute__((aligned(16))), is[1] __attribute__((aligned(16)));

	was[0] = NARROW(from);
	is[0] = NARROW(to);
	lv2syscall4(8, 0x7964, COBRA_PTR(was), COBRA_PTR(is), 1);
	return_to_user_prog(s32);
}
