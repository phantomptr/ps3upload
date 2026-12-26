/* Runs the play plugin's real source on this computer. */
#include "shim.h"
#undef netBind

const char *on_ps3(const char *path)
{
	static char here[1024];
	snprintf(here, sizeof(here), "%s%s", getenv("FAKE_ROOT") ? getenv("FAKE_ROOT") : "", path);
	if (getenv("FAKE_ROOT"))
		shim_stay_inside(here, getenv("FAKE_ROOT"));
	/* The XMB writes its settings while they are being copied: "<settings>.meanwhile" takes their place. */
	if (strstr(path, "/xRegistry.1.sys")) {
		static char from[1100], to[1024];
		snprintf(to, sizeof(to), "%s/dev_flash2/etc/xRegistry.sys", getenv("FAKE_ROOT"));
		snprintf(from, sizeof(from), "%s.meanwhile", to);
		rename(from, to);
		/* "<settings>.late": the same, when the copy has been written already. */
		struct stat copy;
		if (stat(here, &copy) == 0 && copy.st_size > 0) {
			snprintf(from, sizeof(from), "%s.late", to);
			rename(from, to);
		}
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

u32 vshmain_get_running_mode(void) { return VSH_RUNNING_XMB; }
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
	if (!strcmp(name, "premo_plugin"))
		return there("premo_plugin");
	return strcmp(name, "game_plugin") == 0 ? there("game_plugin") : !strcmp(name, "explore_plugin") ? !there("taken") : 0;
}

u32 paf_plugin_get_interface(u32 plugin, u32 id) { return plugin == 1 && id == 1 ? 30 : 0; }
/* The menu: opens Remote Play ($FAKE_ROOT/premo_plugin) when it was led there; with $FAKE_ROOT/no_premo it does nothing. */
u64 fake_xmb_call(u32 interface, int entry, u64 a, u64 b, u64 c)
{
	static int column, item;
	const char *what = (const char *)(uintptr_t)a;
	char path[1100];

	if (interface != 30 || entry != 6 || b || c)
		abort();
	if (!strcmp(what, "close_all_list"))
		column = item = 0;
	else if (!strcmp(what, "focus_category network"))
		column = 1;
	else if (!strcmp(what, "focus_segment_index seg_premo"))
		item = column;
	else if (!strcmp(what, "exec_push") && item) {
		snprintf(path, sizeof(path), "%s/premo_plugin", getenv("FAKE_ROOT"));
		if (!there("no_premo"))
			close(open(path, O_CREAT | O_WRONLY, 0600));
	} else
		abort();
	return 0;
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
	if (getenv("FAKE_POINTS")) { /* no two points beside each other are the same: 1 of so many across and down */
		u32 step = atoi(getenv("FAKE_POINTS"));

		return wiped ? 0xFF000000 : 0xFF000000 | (40 + x % step * 80) << 16 | (40 + y % step * 80) << 8 | 100;
	}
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
	if (d->button[3] & (there("circle_enters") ? 0x40 : 0x20) && there("premo_plugin")) { /* the button that goes back: Remote Play closes */
		char path[1100];
		snprintf(path, sizeof(path), "%s/premo_plugin", getenv("FAKE_ROOT"));
		unlink(path);
	}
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

/* "<settings>.fails" with a number in it: that write to the settings breaks off halfway, once. */
#undef sysLv2FsWrite
s32 breaking_write(s32 fd, const void *p, u64 n, u64 *w)
{
	char name[1100], text[16] = "";
	struct stat file, settings;
	int left, f;

	snprintf(name, sizeof(name), "%s/dev_flash2/etc/xRegistry.sys", getenv("FAKE_ROOT"));
	if (stat(name, &settings) == 0 && fstat(fd, &file) == 0 && file.st_ino == settings.st_ino) {
		strcat(name, ".fails");
		if ((f = open(name, O_RDWR)) >= 0) {
			left = read(f, text, sizeof(text) - 1) > 0 ? atoi(text) - 1 : 0;
			ftruncate(f, 0);
			if (left > 0)
				pwrite(f, text, snprintf(text, sizeof(text), "%d", left), 0);
			else
				unlink(name);
			close(f);
			if (left <= 0) {
				*w = write(fd, p, n / 2);
				return -1;
			}
		}
	}
	return sysLv2FsWrite(fd, p, n, w);
}
