/* Runs the play plugin's real source on this computer. */
#include "shim.h"
#undef netBind

const char *on_ps3(const char *path)
{
	static char here[1024];
	snprintf(here, sizeof(here), "%s%s", getenv("FAKE_ROOT") ? getenv("FAKE_ROOT") : "", path);
	/* The XMB writes its settings while they are being copied: "<settings>.meanwhile" takes their place. */
	if (strstr(path, "/xRegistry.1.sys")) {
		static char from[1100], to[1024];
		snprintf(to, sizeof(to), "%s/dev_flash2/etc/xRegistry.sys", getenv("FAKE_ROOT"));
		snprintf(from, sizeof(from), "%s.meanwhile", to);
		rename(from, to);
	}
	return here;
}

int fake_bind(int s, const struct sockaddr *a, socklen_t n)
{
	struct sockaddr_in here = *(const struct sockaddr_in *)a;
	socklen_t len = sizeof(here);
	(void)n;
	here.sin_port = getenv("FAKE_PORT") ? htons(atoi(getenv("FAKE_PORT"))) : 0;
	here.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	int r = bind(s, (struct sockaddr *)&here, sizeof(here));
	listen(s, 8); /* before anybody hears of the port */
	getsockname(s, (struct sockaddr *)&here, &len);
	printf("port %d\n", ntohs(here.sin_port));
	fflush(stdout);
	return r;
}

void vshNotify(const char *text) { (void)text; }

/* A game starts: $FAKE_ROOT/game_plugin is there first, and $FAKE_ROOT/taken when it has the video memory. */
static int there(const char *name)
{
	char path[1100];

	snprintf(path, sizeof(path), "%s/%s", getenv("FAKE_ROOT") ? getenv("FAKE_ROOT") : "", name);
	return access(path, F_OK) == 0;
}
u32 paf_view_find(const char *name)
{
	return strcmp(name, "game_plugin") == 0 ? there("game_plugin") : !strcmp(name, "explore_plugin") ? !there("taken") : 0;
}

/* A picture whose points tell their place; $FAKE_SCREEN: width height pitch start. With $FAKE_FLIPS the next picture is
 * shown after every so many reads, from the other of two places; the place that is not shown is wiped at once. */
static u32 screen[4];
static u32 screen_part(int i)
{
	const char *e = getenv("FAKE_SCREEN");
	if (e && !screen[0])
		sscanf(e, "%u %u %u %u", &screen[0], &screen[1], &screen[2], &screen[3]);
	return screen[i];
}
u32 paf_display_width(void) { return screen_part(0); }
u32 paf_display_height(void) { return screen_part(1); }
s32 paf_display_pitch(u32 *pitch, u32 *depth) { *pitch = screen_part(2); *depth = 18; return 0; }
u32 fake_memory(u32 at)
{
	static u32 reads, second;
	const char *flips = getenv("FAKE_FLIPS");
	u32 x, y, behind = screen[2] * screen[1], wiped = 0;

	if (reads++ % 64 == 0 && there("taken")) {
		fprintf(stderr, "read the video memory of a game\n");
		abort(); /* a PS3 freezes */
	}
	if (flips && reads % atoi(flips) == 0)
		second = !second;
	if (at == 0x60201104)
		return screen[3] + (second ? behind : 0);
	at -= 0xC0000000u + screen[3];
	if (flips && at >= behind) {
		at -= behind;
		wiped = !second;
	} else
		wiped = second;
	x = at % screen[2] / 4;
	y = at / screen[2];
	if (at % 4 || x >= screen[0] || y >= screen[1])
		abort(); /* outside of the picture */
	return wiped ? 0xFF000000 : 0xFF000000 | (x * 255 / screen[0]) << 16 | (y * 255 / screen[1]) << 8 | (x < screen[0] / 2 ? 40 : 200);
}

u64 fake_syscall(u64 number, u64 a, u64 b, u64 c, u64 d, u64 e)
{
	(void)a; (void)d; (void)e;
	if (number == 574) {
		*(s32 *)b = 3;
		printf("connected %llu\n", (unsigned long long)c);
		fflush(stdout);
	}
	return 0;
}

u32 ioPadLddDataInsert(s32 handle, padData *d)
{
	printf("pad %d:", handle);
	for (int i = 0; i < d->len; i++)
		printf(" %x", d->button[i]);
	printf("\n");
	fflush(stdout);
	return 0;
}

s32 ioPadLddUnregisterController(s32 handle)
{
	printf("gone %d\n", handle);
	fflush(stdout);
	return 0;
}

int play_start(size_t, void *);
int play_stop(size_t, void *);

int main(void)
{
	play_start(0, NULL);
	while (getchar() != EOF)
		;
	play_stop(0, NULL);
	return 0;
}
