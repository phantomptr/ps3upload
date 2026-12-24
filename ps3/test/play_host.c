/* Runs the play plugin's real source on this computer. */
#include "shim.h"
#undef netBind

static u8 paired[0x4B8];
/* The loader's way to call the XMB's functions needs the PS3; here the address is only a mark. */
static u32 fake_table[2] = { 1, 2 };

const char *on_ps3(const char *path)
{
	static char here[1024];
	snprintf(here, sizeof(here), "%s%s", getenv("FAKE_ROOT") ? getenv("FAKE_ROOT") : "", path);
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

u32 *fake_premo_table(void) { return fake_table; }
u64 vsh_call(u32 function, u64 a, u64 b)
{
	(void)b;
	for (u32 i = 0; i < sizeof(paired); i++)
		paired[i] = i * 7;
	if (function != 2)
		abort(); /* only the reading one may ever be called */
	memcpy((void *)a, paired, sizeof(paired));
	return 0;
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
