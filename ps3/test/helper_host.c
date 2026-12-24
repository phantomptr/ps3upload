/* Runs the helper's real source on this computer. Prints its port, stops at the end of stdin. */
#include "shim.h"
#undef netBind

const char *on_ps3(const char *path)
{
	static _Thread_local char full[1024];
	snprintf(full, sizeof(full), "%s%s", getenv("FAKE_PS3"), path);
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
	if (e)
		snprintf(out->d_name, sizeof(out->d_name), "%s", e->d_name);
	return 0;
}
s32 shim_close_dir(s32 fd) { return closedir(dirs[fd]); }

void vshNotify(const char *text) { fprintf(stderr, "TV: %s\n", text); }

u64 fake_syscall(u64 number, u64 a, u64 b, u64 c, u64 d, u64 e)
{
	switch (number) {
	case 8: { /* Cobra: six places for plugins */
		static char loaded[7][512];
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
		if (a == 0x7777 && c >= 1 && c <= 6)
			strcpy((char *)e, loaded[c]);
		return 0;
	}
	case 383: *(u32 *)b = (a ? 57u : 61u) << 24; return 0;
	case 409: *(u8 *)d = 97; return 0;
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
	helper_stop(0, NULL);
	return 0;
}
