/* The app in the PS3's Game column. Opened, it starts PS3Upload's loader in the background and goes
 * back to the XMB. It changes nothing that runs at boot: after a restart, open it again.
 *
 * One beep: started. Three beeps: not; the reason is in /dev_hdd0/tmp/ps3upload/setup.txt. */
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/file.h>
#include <sys/process.h>

#include "cobra.h"

#define LOADER "/dev_hdd0/game/" APPID "/USRDIR/loader.sprx"

SYS_PROCESS_PARAM(1001, 0x10000)

static void beep(void)
{
	lv2syscall3(392, 0x1004, 0x4, 0x6);
}

static int finish(const char *text, s32 code)
{
	FILE *f = fopen("/dev_hdd0/tmp/ps3upload/setup.txt", "w");
	int i;

	if (f) {
		fprintf(f, "%s (0x%08x)\n", text, (unsigned)code);
		fclose(f);
	}
	for (i = 0; i < (code ? 3 : 1); i++) {
		beep();
		usleep(300 * 1000);
	}
	return code ? 1 : 0;
}

int main(void)
{
	u32 slot;
	s32 r = 0;

	sysLv2FsMkdir("/dev_hdd0/tmp/ps3upload", 0777);
	slot = cobra_find_plugin(LOADER);
	if (slot) { /* from this app, maybe an older version */
		r = cobra_unload_plugin(slot);
		if (r != 0)
			return finish("the loader that is running does not stop: restart the PS3", r);
		sleep(1);
	}
	slot = cobra_load_into_free_slot(LOADER, &r);
	return finish(slot ? "the loader was started" : "the loader was not started", slot ? 0 : r);
}
