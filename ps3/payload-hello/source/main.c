/* The first plugin to send to the loader: says hello on the TV, leaves a note on the drive, and stays
 * until another one is sent. */
#include <stdio.h>
#include <sys/file.h>
#include <sys/moduleexport.h>
#include <sys/systime.h>
#include <vsh/plugin.h>
#include <vsh/vsh.h>

SYS_MODULE_INFO(ps3upload_hello, 0, 0, 1);
SYS_MODULE_START(hello_start);
SYS_MODULE_STOP(hello_stop);

static vsh_plugin_thread worker;

static void write_note(const char *text, int length)
{
	s32 fd;
	u64 wrote;

	if (sysLv2FsOpen("/dev_hdd0/tmp/ps3upload/hello.txt", SYS_O_WRONLY | SYS_O_CREAT | SYS_O_TRUNC, &fd, 0666, NULL, 0) != 0)
		return;
	sysLv2FsWrite(fd, text, length, &wrote);
	sysLv2FsClose(fd);
}

static void run(vsh_plugin_thread *t)
{
	char text[96];
	u32 seconds = 0;
	int n;

	vshNotify("Hello from PS3Upload, sent over the network");
	while (!vshPluginShouldStop(t)) {
		if (seconds % 10 == 0) {
			n = snprintf(text, sizeof(text), "hello has been running for %u seconds, mode %u\n", seconds,
				     vshmain_get_running_mode());
			if (n > 0 && n < (int)sizeof(text))
				write_note(text, n);
		}
		sysUsleep(1000 * 1000);
		seconds++;
	}
	write_note("hello was stopped\n", 18);
}

int hello_start(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	vshPluginThreadStart(&worker, run, 1000, 0x4000, "ps3upload_hello");
	return SYS_PRX_RESIDENT;
}

int hello_stop(size_t args, void *argp)
{
	(void)args;
	(void)argp;
	vshPluginThreadStop(&worker);
	return SYS_PRX_STOP_OK;
}
