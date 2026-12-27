/* Runs the helper's real source on this computer. Prints its port, stops at the end of stdin. */
#include "shim.h"
#undef netBind

const char *on_ps3(const char *path)
{
	static _Thread_local char full[1024];
	snprintf(full, sizeof(full), "%s%s", getenv("FAKE_PS3"), path);
	shim_stay_inside(full, getenv("FAKE_PS3"));
	return full;
}

int fake_bind(int s, const struct sockaddr *a, socklen_t n)
{
	struct sockaddr_in here = *(const struct sockaddr_in *)a;
	socklen_t len = sizeof(here);
	int fixed = here.sin_port != 0;
	(void)n;
	here.sin_port = fixed && getenv("FAKE_PORT") ? htons(atoi(getenv("FAKE_PORT"))) : 0;
	here.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	int r = bind(s, (struct sockaddr *)&here, sizeof(here));
	listen(s, 8); /* before anybody hears of the port */
	getsockname(s, (struct sockaddr *)&here, &len);
	if (fixed) {
		printf("port %d\n", ntohs(here.sin_port));
		fflush(stdout);
	}
	return r;
}

static DIR *dirs[64];
s32 shim_open_dir(const char *path, s32 *fd)
{
	DIR *d = opendir(on_ps3(path));
	if (!d)
		return -1;
	*fd = dirfd(d);
	if (*fd >= 64)
		abort();
	dirs[*fd] = d;
	return 0;
}
s32 shim_read_dir(s32 fd, sysFSDirent *out, u64 *read)
{
	struct dirent *e = readdir(dirs[fd]);
	*read = e ? sizeof(*out) : 0;
	if (e && !strcmp(e->d_name, "READ ERROR")) /* a drive that is going bad */
		return 0x8001002B;
	if (e)
		snprintf(out->d_name, sizeof(out->d_name), "%s", e->d_name);
	return 0;
}
s32 shim_close_dir(s32 fd) { return closedir(dirs[fd]); }

/* The XMB: its parts by number, and the two tables of functions that XINSTALL uses. */
static int game_ext;
u32 paf_view_find(const char *name)
{
	if (!strcmp(name, "game_ext_plugin"))
		return game_ext ? 3 : 0;
	if (!strcmp(name, "game_plugin")) /* a game starts */
		return access(on_ps3("/game_plugin"), F_OK) == 0 || access(on_ps3("/started"), F_OK) == 0 ? 4 : 0;
	if (!strcmp(name, "explore_plugin")) /* put away while something starts or runs */
		return access(on_ps3("/started"), F_OK) != 0;
	return !strcmp(name, "xmb_plugin") ? 2 : 0;
}
u32 paf_plugin_get_interface(u32 plugin, u32 id)
{ return plugin == 2 && id == 0x584D4D30 ? 20 : id != 1 ? 0 : plugin == 3 ? 30 : plugin == 1 ? 40 : plugin == 4 ? 50 : 0; }
/* $FAKE_PS3/started: something runs. $FAKE_PS3/no_start: the menu does nothing when told to. */
u32 vshmain_get_running_mode(void) { return access(on_ps3("/started"), F_OK) == 0; }
static u32 process = 7;
u32 vshmain_get_game_process_id(void) { if (access(on_ps3("/another"), F_OK) == 0) { unlink(on_ps3("/another")); process++; } return process; }
static void *later(void *f) { usleep(getenv("FAKE_SLOW_MENU") ? 3000000 : 100000); game_ext = 1; ((void (*)(void))f)(); return NULL; }
u64 fake_xmb_call(u32 interface, int entry, u64 a, u64 b, u64 c)
{
	pthread_t t;
	(void)c;
	if (interface == 20 && entry == 3 && a == 0x16) {
		pthread_create(&t, NULL, later, (void *)(uintptr_t)b);
		pthread_detach(t);
	} else if (interface == 30 && entry == 0)
		fprintf(stderr, "PAGE\n");
	else if (interface == 30 && entry == 34)
		fprintf(stderr, "INSTALL %s\n", (char *)(uintptr_t)a);
	else if (interface == 40 && entry == 6) {
		const char *what = (char *)(uintptr_t)a;
		static char at[128];
		fprintf(stderr, "MENU %s\n", what);
		if (!strncmp(what, "focus_segment_index ", 20))
			snprintf(at, sizeof(at), "%s", what + 20);
		else if (strcmp(what, "exec_push"))
			at[0] = 0;
		else if (at[0] && access(on_ps3("/no_start"), F_OK) != 0)
			fclose(fopen(on_ps3("/started"), "w"));
	} else if (interface == 50 && entry == 8) {
		strcpy((char *)(uintptr_t)a + 4, "BLUS30000");
		strcpy((char *)(uintptr_t)a + 0x14, "A Game\nin two lines");
		fprintf(stderr, "INFO\n");
	} else if (interface == 50 && entry == 3) {
		fprintf(stderr, "EXIT %llu\n", (unsigned long long)a);
		unlink(on_ps3("/started"));
		unlink(on_ps3("/game_plugin"));
	} else
		abort();
	return 0;
}
void vshNotify(const char *text) { fprintf(stderr, "TV: %s\n", text); }

static const void *narrow[256];
static u8 narrowed;
u32 shim_narrow(const void *p) { if (!p) return 0; if (!++narrowed) narrowed = 1; narrow[narrowed] = p; return narrowed; }
const char *shim_wide(u32 n) { return n && n < 256 ? narrow[n] : NULL; }

static u8 policy = 1; /* who has the fan: 1 the PS3, 2 a program */
/* How warm it is, how fast the fan (0 to 255), and who takes it: $FAKE_PS3/heat, /fan, /policy */
static int number_in(const char *file, int usual)
{
	FILE *f = fopen(on_ps3(file), "r");
	if (f) {
		usual = fscanf(f, "%d", &usual) == 1 ? usual : 0;
		fclose(f);
	}
	return usual;
}
u64 fake_syscall(u64 number, u64 a, u64 b, u64 c, u64 d, u64 e)
{
	switch (number) {
	case 8: { /* Cobra: six places for plugins */
		static char loaded[7][512];
		static int before;
		if (!before++ && getenv("FAKE_LOADER"))
			strcpy(loaded[1], "/dev_hdd0/game/PSUP00001/USRDIR/loader.sprx");
		if (a == 0x1EE7 && b >= 1 && b <= 6) {
			if (loaded[b][0])
				return 0x80010011;
			fprintf(stderr, "LOAD %s\n", (char *)c);
			if (access(on_ps3((char *)c), R_OK))
				return 0x80010006;
			snprintf(loaded[b], sizeof(loaded[b]), "%s", (char *)c);
			return 0;
		}
		if (a == 0x364F && b >= 1 && b <= 6) {
			fprintf(stderr, "UNLOAD %llu\n", (unsigned long long)b);
			loaded[b][0] = 0;
			return 0;
		}
		if (a == 0x7777 && b == 0x2235) {
			fprintf(stderr, "FAN %llu\n", (unsigned long long)c);
			policy = getenv("FAKE_OLD_COBRA") ? policy : c == 1 ? 1 : 2;
			return 0;
		}
		{ /* disc images; the drive itself is empty */
			static u32 kind;
			static char file[0x420];
			static int in;
			if (a == 0x7020) {
				*(u32 *)b = 0;
				*(u32 *)c = in ? 0xFF71 : 0;
				*(u32 *)d = kind ? 0xFF71 : 0;
				return 0;
			}
			if (a == 0x7022) {
				fprintf(stderr, "EVENT %llu %llx\n", (unsigned long long)b, (unsigned long long)c);
				if (b == 4 || b == 7)
					in = b == 7 && kind;
				if (in && kind != 2 && kind != 4)
					mkdir(on_ps3("/dev_bdvd"), 0777);
				else
					rmdir(on_ps3("/dev_bdvd"));
				return 0;
			}
			if (a == 0x7023) {
				if (*(u32 *)b != 0x428)
					return 0x80010002;
				((u32 *)b)[1] = kind;
				strcpy((char *)b + 8, file);
				return 0;
			}
			if (a == 0x702C) {
				if (in)
					abort(); /* it has to be ejected first */
				kind = file[0] = 0;
				return 0;
			}
			if (a >= 0x7024 && a <= 0x7028) {
				u32 parts = a == 0x7027 ? 1 : b, tracks = a == 0x7027 ? c : a == 0x7028 ? d : 0;
				const u8 *track = (u8 *)(a == 0x7027 ? d : e);
				if (kind || in)
					return 0x8001000A;
				fprintf(stderr, "DISC %llx", (unsigned long long)a);
				for (u32 i = 0; i < parts; i++) {
					const char *name = shim_wide(a == 0x7027 ? (u32)b : ((u32 *)c)[i]);
					if (!i)
						snprintf(file, sizeof(file), "%s", name);
					fprintf(stderr, " %s", name);
				}
				for (u32 i = 0; i < tracks; i++, track += 8)
					fprintf(stderr, " %u/%x/%u", track[2], track[1], *(u32 *)(track + 4));
				fprintf(stderr, "\n");
				if (access(on_ps3("/bad_disc"), F_OK) == 0)
					return 0x80010002;
				kind = a == 0x7024 ? 1 : a == 0x7028 ? 2 : a == 0x7027 ? 4 : a == 0x7026 ? 5 : 6;
				return 0;
			}
			if (a == 0x7964) {
				u32 from = *(u32 *)b, to = *(u32 *)c;
				fprintf(stderr, "MAP %s %s\n", shim_wide(from), to ? shim_wide(to) : "-");
				return 0;
			}
		}
		if (a == 0x7777 && c >= 1 && c <= 6)
			strcpy((char *)e, loaded[c]);
		return 0;
	}
	case 383: *(u32 *)b = (a ? 57u : (u32)number_in("/heat", 61)) << 24; return 0;
	case 409: if (getenv("FAKE_NO_FAN")) return 0x80010003; *(u8 *)c = policy = number_in("/policy", policy); unlink(on_ps3("/policy")); *(u8 *)d = number_in("/fan", 97); return 0;
	case 389: fprintf(stderr, "SPEED %llu %llu %llu\n", (unsigned long long)a, (unsigned long long)b, (unsigned long long)c); return 0;
	case 119: *(u64 *)a = 1700000000; return 0;
	case 144:
		if (!getenv("FAKE_ZONE")) { *(s32 *)a = -480; *(s32 *)b = 0; return 0; }
		if (sscanf(getenv("FAKE_ZONE"), "%d %d", (s32 *)a, (s32 *)b) != 2) return 0x80010003;
		return 0;
	case 840: *(u64 *)c = 120000000000ull; return 0;
	case 379: fprintf(stderr, "POWER 0x%llx\n", (unsigned long long)a); return 0;
	}
	return 0x80010003;
}

int helper_start(size_t, void *);
int helper_stop(size_t, void *);

int main(void)
{
	helper_start(0, NULL);
	while (getchar() != EOF)
		;
	if (helper_stop(0, NULL) != 0) {
		fprintf(stderr, "STAYS\n");
		while (helper_stop(0, NULL) != 0)
			usleep(50000);
	}
	return 0;
}
