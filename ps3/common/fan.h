/* Which of the two that can run the fan should have it: the PS3 itself, or Cobra's own control, which keeps the chips
 * below a temperature. Cobra's is a loop in the kernel (stage2/fan_control.c): it looks every 3 seconds, goes up by 2 %
 * while it is warmer than wanted and down by 1.5 % when it is 3 degrees cooler, never below 33 %, and to 97 % from 80
 * degrees on. It needs nobody: when our plugin ends or crashes it goes on. So we never set a speed that stays, we only
 * say who has the fan and how warm it may get.
 *
 * No system calls in here: test/fan_sim.c runs this against a pretend PS3 for hours in a moment. */
#pragma once

#include <string.h>
#include <ppu-types.h>

typedef struct {
	const char *name;
	u8 keep; /* what Cobra is told: 60, 65, 70 or 75 */
	u8 take; /* the smart ones: from here on Cobra has the fan; 0: always */
	u8 give; /* so cool for ten minutes: back to the PS3, which is quieter */
} fan_choice;

static const fan_choice fan_choices[] = {
	{ "auto", 0, 0, 0 },
	{ "60", 60, 0, 0 },
	{ "65", 65, 0, 0 },
	{ "70", 70, 0, 0 },
	{ "75", 75, 0, 0 },
	{ "quiet", 70, 72, 64 },
	{ "balanced", 65, 68, 60 },
	{ "cool", 60, 62, 54 },
};
#define FAN_CHOICES ((int)(sizeof(fan_choices) / sizeof(*fan_choices)))

#define FAN_TICK 5 /* seconds between two looks */
#define FAN_TICKS(seconds) ((seconds) / FAN_TICK)
/* So often it is taken again when it does not stay; then something else wants it, or it cannot be done here. */
#define FAN_TRIES 3

enum { FAN_LEAVE, FAN_TAKE, FAN_GIVE };

typedef struct {
	int choice;
	u8 keep;       /* what Cobra keeps for us now; 0: the PS3 has the fan */
	u8 trouble;    /* it did not stay ours */
	u8 stays;      /* it was needed again soon after it was given back: no more of that */
	u8 tries;
	u32 hot, cool, lost, blind, well; /* for so many looks */
	u32 given;     /* looks since it was given back, 0: never */
	u8 past[FAN_TICKS(30)]; /* the last half minute */
	u32 seen;
	s32 side;      /* 1: warmer than Cobra lets it get, -1: cooler */
	u32 waiting;   /* for so many looks, and Cobra had this speed when it began */
	u8 speed;
} fan_state;

static inline int fan_find(const char *name)
{
	int i;

	for (i = 0; i < FAN_CHOICES; i++)
		if (strcmp(name, fan_choices[i].name) == 0)
			return i;
	return -1;
}

/* `keep`: what Cobra was told just now. */
static inline void fan_begin(fan_state *f, int choice, u8 keep)
{
	memset(f, 0, sizeof(*f));
	f->choice = choice;
	f->keep = keep;
}

/* Rose by 4 degrees within half a minute. */
static inline int fan_climbs(fan_state *f, u8 warmest)
{
	const u32 room = sizeof(f->past);
	u32 i, had = f->seen < room ? f->seen : room;
	int climbs = 0;

	for (i = 0; i < had; i++)
		if (warmest >= f->past[i] + 4)
			climbs = 1;
	f->past[f->seen++ % room] = warmest;
	return climbs;
}

/* Whether Cobra's control does nothing: too warm for a minute and the fan not faster, or too cool and not slower.
 * Somebody set a speed of their own, or it ended. */
static inline int fan_is_stuck(fan_state *f, u8 warmest, u8 speed)
{
	s32 side = warmest > f->keep && speed < 0xF0 ? 1 : warmest + 2 < f->keep && speed > 0x5A ? -1 : 0;

	if (side != f->side || !side) {
		f->side = side;
		f->waiting = 0;
		f->speed = speed;
		return 0;
	}
	if (++f->waiting < FAN_TICKS(60))
		return 0;
	f->waiting = 0;
	if (side > 0 ? speed > f->speed : speed < f->speed) {
		f->speed = speed;
		return 0;
	}
	return 1;
}

static inline int fan_again(fan_state *f)
{
	if (f->tries++ < FAN_TRIES)
		return FAN_TAKE;
	f->trouble = 1;
	return FAN_GIVE; /* whatever is wrong, the PS3 looks after itself */
}

/* One look. `warmest` of the chips in degrees, 0: it could not be read; `speed` of the fan, 0 to 255; `taken`: a program
 * has the fan, not the PS3. What the caller has to do then. */
static inline int fan_think(fan_state *f, u8 warmest, u8 speed, int taken)
{
	const fan_choice *c = &fan_choices[f->choice];
	int climbs, what = FAN_LEAVE;

	if (warmest == 0) {
		if (++f->blind == FAN_TICKS(30) && f->keep) {
			f->trouble = 1;
			f->keep = 0;
			return FAN_GIVE;
		}
		return FAN_LEAVE;
	}
	f->blind = 0;
	climbs = fan_climbs(f, warmest);
	if (f->given)
		f->given++;
	if (!f->keep) {
		/* Cobra's loop may have been just about to set a speed when it was told to end. */
		if (f->given && f->given <= FAN_TICKS(20) && taken)
			return FAN_GIVE;
		if (f->trouble || !c->keep)
			return FAN_LEAVE;
		f->hot = warmest >= c->take ? f->hot + 1 : 0;
		if (!c->take || f->hot >= 2 || (climbs && warmest + 4 >= c->take))
			what = FAN_TAKE;
		if (what == FAN_TAKE && f->given && f->given < FAN_TICKS(30 * 60))
			f->stays = 1;
	} else {
		f->lost = taken ? 0 : f->lost + 1;
		f->cool = c->give && warmest <= c->give ? f->cool + 1 : 0;
		if (f->lost >= FAN_TICKS(30) || fan_is_stuck(f, warmest, speed))
			what = fan_again(f);
		else if (f->cool >= FAN_TICKS(10 * 60) && !f->stays)
			what = FAN_GIVE;
		else if (++f->well >= FAN_TICKS(3600))
			f->tries = 0;
	}
	if (what != FAN_LEAVE) {
		f->hot = f->cool = f->lost = f->waiting = f->well = 0;
		f->side = 0;
		f->keep = what == FAN_TAKE ? c->keep : 0;
		f->given = what == FAN_GIVE ? 1 : 0;
	}
	return what;
}
