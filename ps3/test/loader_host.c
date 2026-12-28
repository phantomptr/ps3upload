/* Runs the loader's real source on this computer. Prints its port, stops at the end of stdin.
 * The pretend Cobra: slot 6 can be taken from the start, a plugin can refuse to start or to stop. */
#include "shim.h"
#undef netBind

static char slots[7][512];
static int refuse_stop;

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
	(void)n;
	here.sin_port = 0; /* any free one */
	here.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	int r = bind(s, (struct sockaddr *)&here, sizeof(here));
	listen(s, 8); /* before anybody hears of the port */
	getsockname(s, (struct sockaddr *)&here, &len);
	printf("port %d\n", ntohs(here.sin_port));
	fflush(stdout);
	return r;
}

/* The XMB's main part, once it is up: with $FAKE_BOOT not at the first two looks, as when the PS3 starts; never with $FAKE_NO_XMB. */
u32 paf_view_find(const char *name)
{
	static int looks;

	return !strcmp(name, "explore_plugin") && !getenv("FAKE_NO_XMB") && !getenv("FAKE_GAME") && (!getenv("FAKE_BOOT") || ++looks > 2) ? 1 : 0;
}
/* $FAKE_GAME: a game runs. */
u32 vshmain_get_running_mode(void) { return getenv("FAKE_GAME") ? VSH_RUNNING_GAME : VSH_RUNNING_XMB; }
void vshNotify(const char *text) { fprintf(stderr, "TV: %s\n", text); }

u64 fake_syscall(u64 number, u64 a, u64 b, u64 c, u64 d, u64 e)
{
	/* The fan: a program has it with $FAKE_FAN. */
	if (number == 409) {
		*(u8 *)c = getenv("FAKE_FAN") ? 2 : 1;
		*(u8 *)d = 0x9C;
		return 0;
	}
	if (a == 0x7777 && b == 0x2235) {
		fprintf(stderr, "FAN %llu\n", (unsigned long long)c);
		return 0;
	}
	if (a == 0x1EE7) { /* load into slot b the file c */
		char tail[4] = "";
		if (slots[b][0])
			return 0x80010011;
		FILE *f = fopen(on_ps3((char *)c), "rb");
		if (!f)
			return 0x80010006;
		fseek(f, -4, SEEK_END);
		size_t got = fread(tail, 1, 4, f);
		fclose(f);
		if (got == 4 && !memcmp(tail, "BAD!", 4))
			return 0x80010009;
		refuse_stop = got == 4 && !memcmp(tail, "STAY", 4);
		strcpy(slots[b], (char *)c);
		return 0;
	}
	if (a == 0x364F) { /* unload slot b */
		if (refuse_stop)
			return 0x8001000A;
		slots[b][0] = 0;
		return 0;
	}
	if (a == 0x7777 && b == 0x0047) { /* what is in slot c */
		strcpy((char *)d, slots[c][0] ? "a_plugin" : "");
		strcpy((char *)e, slots[c]);
		return 0;
	}
	return 0x80010003;
}

/* Only what the loader asks for: is it there? */
int loader_start(size_t, void *);
int loader_stop(size_t, void *);

int main(int argc, char **argv)
{
	for (int i = 1; i < argc; i++)
		strcpy(slots[atoi(argv[i])], "/dev_hdd0/plugins/somebody_elses.sprx");
	loader_start(0, NULL);
	while (getchar() != EOF)
		;
	loader_stop(0, NULL);
	return 0;
}
