/* What the loader needs of the PS3, on this computer: files in $FAKE_HDD0, plain sockets, and a
 * pretend Cobra (see ../host.c). */
#ifndef SHIM_H
#define SHIM_H
#include <arpa/inet.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
typedef uint8_t u8;
typedef uint32_t u32;
typedef uint64_t u64;
typedef int32_t s32;
const char *on_hdd(const char *path);
u64 fake_syscall(u64 number, u64 a, u64 b, u64 c, u64 d, u64 e);

#define SYS_O_WRONLY O_WRONLY
#define SYS_O_CREAT O_CREAT
#define SYS_O_TRUNC O_TRUNC
#define SYS_O_APPEND O_APPEND
static inline s32 sysLv2FsOpen(const char *p, s32 f, s32 *fd, u32 m, const void *a, u64 n)
{ (void)a; (void)n; *fd = open(on_hdd(p), f, m); return *fd < 0 ? -1 : 0; }
static inline s32 sysLv2FsWrite(s32 fd, const void *p, u64 n, u64 *w) { ssize_t r = write(fd, p, n); *w = r < 0 ? 0 : r; return r < 0; }
static inline s32 sysLv2FsClose(s32 fd) { return close(fd); }
static inline s32 sysLv2FsFsync(s32 fd) { return fsync(fd); }
static inline s32 sysLv2FsUnlink(const char *p) { return unlink(on_hdd(p)); }
static inline s32 sysLv2FsMkdir(const char *p, s32 m) { return mkdir(on_hdd(p), m); }
static inline void sysUsleep(u32 us) { usleep(us > 20000 ? 20000 : us); } /* no need to wait for an XMB */

#define netSocket socket
#define netBind fake_bind
#define netListen listen
#define netAccept accept
#define netRecv recv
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

typedef struct vsh_plugin_thread vsh_plugin_thread;
struct vsh_plugin_thread { pthread_t id; volatile s32 stop; void (*entry)(vsh_plugin_thread *); };
static inline void *shim_thread(void *a) { vsh_plugin_thread *t = a; t->entry(t); return NULL; }
static inline s32 vshPluginThreadStart(vsh_plugin_thread *t, void (*f)(vsh_plugin_thread *), s32 p, u64 s, const char *n)
{ (void)p; (void)s; (void)n; t->entry = f; t->stop = 0; return pthread_create(&t->id, NULL, shim_thread, t); }
static inline s32 vshPluginShouldStop(const vsh_plugin_thread *t) { return t->stop; }
static inline void vshPluginThreadStop(vsh_plugin_thread *t) { t->stop = 1; pthread_join(t->id, NULL); }
#define VSH_RUNNING_XMB 0
static inline u32 vshmain_get_running_mode(void) { return VSH_RUNNING_XMB; }
void vshNotify(const char *text);

#define lv2syscall2(n, a, b) u64 p1 = fake_syscall(n, a, b, 0, 0, 0)
#define lv2syscall5(n, a, b, c, d, e) u64 p1 = fake_syscall(n, a, b, c, d, e)
#define return_to_user_prog(type) return (type)p1
#endif
