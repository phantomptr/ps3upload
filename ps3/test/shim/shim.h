/* What our plugins need of the PS3, on this computer: files under $FAKE_PS3, plain sockets, and
 * the system calls of ../loader_host.c or ../helper_host.c. */
#ifndef SHIM_H
#define SHIM_H
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;
typedef int32_t s32;
/* The PS3 has no signals: writing to a connection that is gone is only an error there. */
__attribute__((constructor)) static void shim_no_signals(void) { signal(SIGPIPE, SIG_IGN); }
const char *on_ps3(const char *path);
/* The plugins' deletes and renames reach this computer's real files: nothing may lead out of the pretend drives, neither
 * ".." nor a link in a folder's place. */
static inline void shim_stay_inside(const char *full, const char *root)
{
	char folder[1200], real[PATH_MAX], top[PATH_MAX];
	const char *p;

	for (p = full; (p = strstr(p, "/..")) != NULL; p += 3)
		if (p[3] == 0 || p[3] == '/') {
			fprintf(stderr, "LEADS OUT %s\n", full);
			abort();
		}
	snprintf(folder, sizeof(folder), "%s", full);
	while ((p = strrchr(folder, '/')) != NULL && p != folder) {
		folder[p - folder] = 0;
		if (realpath(folder, real) == NULL)
			continue; /* not there yet: what holds it */
		if (realpath(root, top) == NULL)
			return;
		if (strncmp(real, top, strlen(top)) != 0 || (real[strlen(top)] != 0 && real[strlen(top)] != '/')) {
			fprintf(stderr, "LEADS OUT %s\n", full);
			abort();
		}
		return;
	}
}
u64 fake_syscall(u64 number, u64 a, u64 b, u64 c, u64 d, u64 e);

#define SYS_O_WRONLY O_WRONLY
#define SYS_O_CREAT O_CREAT
#define SYS_O_TRUNC O_TRUNC
#define SYS_O_APPEND O_APPEND
static inline s32 sysLv2FsOpen(const char *p, s32 f, s32 *fd, u32 m, const void *a, u64 n)
{ (void)a; (void)n; *fd = open(on_ps3(p), f, m); return *fd < 0 ? -1 : 0; }
/* A test makes this file: the next large piece gets one wrong byte. */
static inline int shim_fault(const char *file, u64 n) { return n > 1000 && unlink(on_ps3(file)) == 0; }
static inline s32 sysLv2FsWrite(s32 fd, const void *p, u64 n, u64 *w)
{
	int bad = shim_fault("/spoil_the_drive", n);
	ssize_t r;
	if (bad)
		((u8 *)p)[n / 2] ^= 1;
	r = write(fd, p, n);
	if (bad)
		((u8 *)p)[n / 2] ^= 1;
	*w = r < 0 ? 0 : r;
	return r < 0;
}
s32 breaking_write(s32 fd, const void *p, u64 n, u64 *w); /* only play_host.c has it */
#ifdef BREAKING_WRITES
#define sysLv2FsWrite breaking_write
#endif
static inline s32 sysLv2FsClose(s32 fd) { return close(fd); }
static inline s32 sysLv2FsFsync(s32 fd) { return fsync(fd); }
static inline s32 sysLv2FsUnlink(const char *p) { return unlink(on_ps3(p)); }
static inline s32 sysLv2FsMkdir(const char *p, s32 m) { return mkdir(on_ps3(p), m); }
/* This computer's clock is only read; what is set is kept here. */
static int64_t shim_clock_off __attribute__((unused));
static inline s32 sysGetCurrentTime(u64 *s, u64 *ns)
{
	static int first;
	struct timespec t;
	if (!first++ && getenv("FAKE_CLOCK"))
		shim_clock_off += atoll(getenv("FAKE_CLOCK"));
	clock_gettime(CLOCK_REALTIME, &t); *s = t.tv_sec + shim_clock_off; *ns = t.tv_nsec; return 0;
}
static inline s32 sysSetCurrentTime(u64 s, u64 ns)
{
	u64 now, part;
	(void)ns;
	fprintf(stderr, "CLOCK\n");
	if (access(on_ps3("/no_clock"), F_OK) == 0)
		return 0; /* says yes and does nothing */
	sysGetCurrentTime(&now, &part);
	shim_clock_off += (int64_t)(s - now);
	return 0;
}
static inline u64 shim_steady_seconds(void) { struct timespec t; clock_gettime(CLOCK_REALTIME, &t); return t.tv_sec; }
static inline void sysUsleep(u32 us) { usleep(us > 20000 ? 20000 : us); } /* no need to wait for an XMB */

/* Opened relative to nothing the caller can see: a file, a folder, a stat, as the PS3 gives them. */
#define SYS_O_RDONLY O_RDONLY
#define SYS_O_RDWR O_RDWR
typedef struct stat sysFSStat;
typedef struct { u8 d_type, d_namlen; char d_name[256]; } sysFSDirent;
s32 shim_open_dir(const char *path, s32 *fd);
s32 shim_read_dir(s32 fd, sysFSDirent *out, u64 *read);
s32 shim_close_dir(s32 fd);
static inline s32 sysLv2FsStat(const char *p, sysFSStat *out)
{ return stat(on_ps3(p), out) == 0 ? 0 : errno == ENOENT ? (s32)0x80010006 : -1; }
#define sysLv2FsOpenDir shim_open_dir
#define sysLv2FsReadDir shim_read_dir
#define sysLv2FsCloseDir shim_close_dir
static inline s32 sysLv2FsRead(s32 fd, void *p, u64 n, u64 *r) { ssize_t g = read(fd, p, n); *r = g < 0 ? 0 : g; return g < 0; }
static inline s32 sysLv2FsLSeek64(s32 fd, u64 at, s32 how, u64 *pos) { off_t o = lseek(fd, at, how); *pos = o; return o < 0; }
static inline s32 sysLv2FsFtruncate(s32 fd, u64 n) { return ftruncate(fd, n); }
static inline s32 sysLv2FsChmod(const char *p, s32 m) { return chmod(on_ps3(p), m); }
static inline s32 sysLv2FsRmdir(const char *p) { return rmdir(on_ps3(p)); }
static inline s32 sysLv2FsRename(const char *a, const char *b)
{ char from[1024]; snprintf(from, sizeof(from), "%s", on_ps3(a)); return rename(from, on_ps3(b)); }
/* A controller of our own, for the play plugin. */
typedef struct { s32 len; u16 button[64]; } padData;
u32 ioPadLddDataInsert(s32 handle, padData *data);
s32 ioPadLddUnregisterController(s32 handle);
static inline s32 ioPadLddGetPortNo(s32 handle) { return handle; }
static inline s32 ioPadSetPortSetting(u32 port, u32 setting) { (void)port; (void)setting; return 0; }

typedef uintptr_t sys_mem_addr_t;
static inline s32 sysMemoryAllocate(size_t n, u64 f, sys_mem_addr_t *a) { (void)f; *a = (uintptr_t)malloc(n); return *a == 0; }
static inline s32 sysMemoryFree(sys_mem_addr_t a) { free((void *)a); return 0; }

#define netGetSockName getsockname
#define netSocket socket
#define netBind fake_bind
#define netListen listen
/* Like the PS3's: it fails when the other side has cut the connection already. */
static inline s32 fake_accept(s32 port, struct sockaddr *from, socklen_t *length)
{
	char c;
	s32 s;

	if (getenv("FAKE_SLOW_ACCEPT"))
		usleep(100 * 1000);
	s = accept(port, from, length);
	if (s >= 0 && unlink(on_ps3("/next_is_another")) == 0) /* another computer */
		((struct sockaddr_in *)from)->sin_addr.s_addr = htonl(0x0A000009);
	if (s >= 0 && recv(s, &c, 1, MSG_PEEK | MSG_DONTWAIT) < 0 && errno != EAGAIN && errno != EWOULDBLOCK) {
		close(s);
		return -1;
	}
	return s;
}
#define netAccept fake_accept
static inline ssize_t fake_recv(int s, void *p, size_t n, int flags)
{
	ssize_t r = recv(s, p, n, flags);
	if (r > 0 && shim_fault("/spoil_the_network", r))
		((u8 *)p)[r / 2] ^= 1;
	return r;
}
#define netRecv fake_recv
/* Time servers: all of them are 127.0.0.1:$FAKE_NTP here. Without it there is no network, and nothing leaves this computer. */
static in_addr_t shim_asked __attribute__((unused));
static inline ssize_t fake_sendto(int s, const void *p, size_t n, int flags, const struct sockaddr *to, socklen_t length)
{
	struct sockaddr_in a = *(const struct sockaddr_in *)to;
	if (!getenv("FAKE_NTP"))
		return -1;
	shim_asked = a.sin_addr.s_addr;
	a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	a.sin_port = htons(atoi(getenv("FAKE_NTP")));
	return sendto(s, p, n, flags, (struct sockaddr *)&a, length);
}
static inline ssize_t fake_recvfrom(int s, void *p, size_t n, int flags, struct sockaddr *from, socklen_t *length)
{
	ssize_t r = recvfrom(s, p, n, flags, from, length);
	((struct sockaddr_in *)from)->sin_addr.s_addr = shim_asked;
	((struct sockaddr_in *)from)->sin_port = htons(123);
	return r;
}
#define netSendTo fake_sendto
#define netRecvFrom fake_recvfrom
#define netSend send
#define netPoll poll
#define netShutdown shutdown
#define netClose close
#define netSetSockOpt setsockopt
int fake_bind(int s, const struct sockaddr *a, socklen_t n);

#define SYS_MODULE_INFO(...) extern int shim_unused
#define SYS_MODULE_START(f) extern int shim_unused
#define SYS_MODULE_STOP(f) extern int shim_unused
#define SYS_PRX_RESIDENT 0
#define SYS_PRX_STOP_OK 0
#define SYS_PRX_STOP_FAIL 1

typedef struct vsh_plugin_thread vsh_plugin_thread;
struct vsh_plugin_thread { pthread_t id; volatile s32 stop; void (*entry)(vsh_plugin_thread *); };
static inline void *shim_thread(void *a) { vsh_plugin_thread *t = a; t->entry(t); return NULL; }
static inline s32 vshPluginThreadStart(vsh_plugin_thread *t, void (*f)(vsh_plugin_thread *), s32 p, u64 s, const char *n)
{ (void)p; (void)s; (void)n; t->entry = f; t->stop = 0; return pthread_create(&t->id, NULL, shim_thread, t); }
static inline s32 vshPluginShouldStop(const vsh_plugin_thread *t) { return t->stop; }
static inline void vshPluginThreadStop(vsh_plugin_thread *t) { t->stop = 1; pthread_join(t->id, NULL); }
#define VSH_RUNNING_XMB 0
#ifndef __APPLE__
#define sin_len sin_zero[0]
#endif
#define VSH_RUNNING_GAME 1
u32 vshmain_get_running_mode(void);
u32 vshmain_get_game_process_id(void);
/* The PS3's kernel reads lists of 32-bit addresses; here they are numbers of a table. */
u32 shim_narrow(const void *p);
const char *shim_wide(u32 n);
#define NARROW(p) shim_narrow(p)
void vshNotify(const char *text);
u32 paf_view_find(const char *name);
u32 paf_plugin_get_interface(u32 plugin, u32 id);

#define lv2syscall3(n, a, b, c) u64 p1 = fake_syscall(n, a, b, c, 0, 0)
#define lv2syscall4(n, a, b, c, d) u64 p1 = fake_syscall(n, a, b, c, d, 0)
#define lv2syscall1(n, a) u64 p1 = fake_syscall(n, a, 0, 0, 0, 0)
#define lv2syscall2(n, a, b) u64 p1 = fake_syscall(n, a, b, 0, 0, 0)
#define lv2syscall5(n, a, b, c, d, e) u64 p1 = fake_syscall(n, a, b, c, d, e)
#define return_to_user_prog(type) return (type)p1
#endif
