/* common/fan.h against a pretend PS3 that gets warm: hours of it in a moment. The heat is made up; Cobra's control is a
 * copy of what stage2/fan_control.c does, second by second. Ends with 1 when something is not as it should be. */
#include "shim.h"
#include "fan.h"

const char *on_ps3(const char *path) { return path; }

static fan_state f;
static double chip;      /* degrees */
static int ps3_has = 1, speed = 71;
/* Cobra */
static int loop, target, starts_in, looks_in, its_speed;
static int bad, taken, given, now;

static void tell(int keep)
{
	loop = 0;
	if (keep) {
		taken++;
		target = keep;
		starts_in = 5;
		ps3_has = 0;
		speed = chip >= 76 ? 0xF8 : speed > 0x68 ? speed : 0x68;
	} else {
		given++;
		ps3_has = 1;
	}
}

/* One second. `power`: how warm it would get at 28 %. */
static void second(double power, int with_us)
{
	int warm = (int)chip;

	if (starts_in && --starts_in == 0) {
		loop = 1;
		looks_in = 5;
		its_speed = 0x80;
	}
	if (loop && --looks_in == 0) {
		looks_in = 3;
		if (warm >= 80)
			speed = its_speed = 0xF8;
		else if (warm > target)
			speed = its_speed = its_speed + 5 > 0xFF ? 0xFF : its_speed + 5;
		else if (warm < target - 2)
			speed = its_speed = its_speed - 4 < 0x55 ? 0x55 : its_speed - 4;
	}
	if (ps3_has)
		speed = 71 + (warm > 70 ? (warm - 70) * 5 : 0);
	/* 25 degrees in the room; the fan takes heat away in proportion */
	chip += ((power - 25) * 0.6 - (chip - 25) * (0.25 + speed / 255.0 * 1.25)) / 60;
	now++;
	if (with_us && now % FAN_TICK == 0 && !starts_in) {
		int what = fan_think(&f, (u8)chip, speed, !ps3_has);
		if (what != FAN_LEAVE)
			tell(what == FAN_TAKE ? f.keep : 0);
	}
}

static double run(int minutes, double power, int with_us)
{
	double hottest = 0;
	int i;

	for (i = 0; i < minutes * 60; i++) {
		second(power, with_us);
		if (chip > hottest)
			hottest = chip;
	}
	return hottest;
}

static void begin(const char *name, double at)
{
	int choice = fan_find(name);

	chip = at;
	ps3_has = 1;
	speed = 71;
	loop = starts_in = taken = given = 0;
	fan_begin(&f, choice, 0);
}

#define CHECK(what) do { if (!(what)) { printf("%s:%d: %s (%.1f degrees, speed %d, taken %d, given %d)\n", __FILE__, __LINE__, #what, chip, speed, taken, given); bad = 1; } } while (0)

int main(void)
{
	static const char *const smart[] = { "quiet", "balanced", "cool" };
	double hottest;
	int i;

	/* The owner's PS3 in its menu, 66 degrees at 28 %: the PS3 keeps its fan, except when it should be cool. */
	for (i = 0; i < 3; i++) {
		begin(smart[i], 40);
		run(180, 66, 1);
		CHECK(i == 2 ? !ps3_has && chip < 63 : ps3_has && taken == 0);
	}
	/* A game: below its goal soon, never near 80, and no back and forth. Then the menu: back to the PS3, once. */
	for (i = 0; i < 3; i++) {
		int keep = fan_choices[fan_find(smart[i])].keep;

		begin(smart[i], 60);
		hottest = run(20, 88, 1);
		CHECK(hottest < 78 && taken == 1 && !ps3_has);
		hottest = run(120, 88, 1);
		CHECK(hottest <= keep + 2 && taken == 1 && given == 0);
		run(240, 52, 1);
		CHECK(ps3_has && given == 1 && taken == 1);
		run(120, 88, 1);
		CHECK(!ps3_has && taken == 2 && chip < keep + 2);
	}
	/* We vanish: right after Cobra was told, in the middle of a game, whenever. It stays cool. */
	for (i = 0; i < 60; i++) {
		begin("balanced", 60);
		while (!taken)
			second(95, 1);
		for (now = 0; now < i;)
			second(95, 1);
		CHECK(run(180, 95, 0) < 80 && speed > 0x68);
	}
	/* A hot one gets everything at once, not 40 %. */
	begin("70", 79);
	for (now = 4; !taken;)
		second(95, 1);
	CHECK(speed == 0xF8);
	/* Somebody set a slow speed and nobody looks: taken again within two minutes. Three times, then the PS3 has it. */
	begin("65", 60);
	run(10, 90, 1);
	loop = 0;
	speed = 0x40;
	run(4, 90, 1);
	CHECK(taken == 2 && loop && chip < 72);
	for (i = 0; i < 200 && !f.trouble; i++) {
		loop = 0;
		if (!ps3_has)
			speed = 0x40;
		run(1, 90, 1);
	}
	CHECK(f.trouble && ps3_has && taken <= 5);
	run(60, 60, 1);
	CHECK(ps3_has && taken <= 5);
	/* The same with one that is much too loud. */
	begin("75", 60);
	run(10, 60, 1);
	loop = 0;
	speed = 0xF0;
	run(5, 60, 1);
	CHECK(taken == 2 && loop);
	/* The PS3 took it back */
	begin("65", 60);
	run(10, 90, 1);
	loop = 0;
	ps3_has = 1;
	run(3, 90, 1);
	CHECK(taken == 2 && !ps3_has);
	/* Nothing to read for half a minute: the PS3 looks after itself. */
	begin("65", 60);
	run(5, 90, 1);
	for (i = 0; i < 5; i++)
		CHECK(fan_think(&f, 0, speed, 1) == FAN_LEAVE);
	CHECK(fan_think(&f, 0, speed, 1) == FAN_GIVE && f.keep == 0 && f.trouble);
	/* Needed again soon after it was given back: then it stays with Cobra, and the fan does not go up and down all day. */
	begin("balanced", 60);
	for (i = 0; i < 12; i++) {
		run(15, 88, 1);
		run(20, 50, 1);
	}
	CHECK(given <= 1);
	/* Given back while Cobra was just about to set a speed: once more. */
	begin("auto", 60);
	f.given = 1;
	ps3_has = 0;
	CHECK(fan_think(&f, 60, 90, 1) == FAN_GIVE);
	CHECK(fan_think(&f, 60, 71, 0) == FAN_LEAVE);
	return bad;
}
