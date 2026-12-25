/* The app in the PS3's Game column. Opened, it starts PS3Upload's loader in the background and goes
 * back to the XMB. It changes nothing that runs at boot: after a restart, open it again.
 *
 * One beep: started; the loader says so on the TV. Three beeps: not; the reason is on the TV and in
 * /dev_hdd0/tmp/ps3upload/setup.txt. */
#include <malloc.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <rsx/rsx.h>
#include <sys/file.h>
#include <sys/process.h>
#include <sysutil/msg.h>
#include <sysutil/sysutil.h>
#include <sysutil/video.h>

#include "cobra.h"
#include "same.h"

#define LOADER BOOT_LOADER
_Static_assert(sizeof(LOADER) == sizeof("/dev_hdd0/game/" APPID "/USRDIR/loader.sprx"), "boot.h and the Makefile name the same app");

SYS_PROCESS_PARAM(1001, 0x10000)

static void beep(void)
{
	lv2syscall3(392, 0x1004, 0x4, 0x6);
}

/* ---- a message on the TV, which needs a picture behind it ---------------------------------------- */

#define MB (1024 * 1024)
#define SHOWN_FOR (2 * 60 * 60) /* pictures: about two minutes, then it ends by itself */

static volatile int answered;

static void on_button(msgButton button, void *unused)
{
	(void)button;
	(void)unused;
	answered = 1;
}

static void on_system(u64 status, u64 param, void *unused)
{
	(void)param;
	(void)unused;
	if (status == SYSUTIL_EXIT_GAME)
		answered = 1;
}

static void show(const char *text)
{
	gcmContextData *gcm = NULL;
	void *io = memalign(MB, MB);
	videoState state;
	videoResolution size;
	videoConfiguration video;
	u32 i, wait;

	if (!io || rsxInit(&gcm, 0x10000, MB, io) != 0)
		return;
	if (videoGetState(0, 0, &state) != 0 || state.state != 0 || videoGetResolution(state.displayMode.resolution, &size) != 0)
		return;
	memset(&video, 0, sizeof(video));
	video.resolution = state.displayMode.resolution;
	video.format = VIDEO_BUFFER_FORMAT_XRGB;
	video.aspect = state.displayMode.aspect;
	video.pitch = size.width * 4;
	if (videoConfigure(0, &video, NULL, 0) != 0)
		return;
	gcmSetFlipMode(GCM_FLIP_VSYNC);
	for (i = 0; i < 2; i++) {
		void *picture = rsxMemalign(64, video.pitch * size.height);
		u32 offset;

		if (!picture || rsxAddressToOffset(picture, &offset) != 0)
			return;
		memset(picture, 0, video.pitch * size.height);
		if (gcmSetDisplayBuffer(i, offset, video.pitch, size.width, size.height) != 0)
			return;
	}
	sysUtilRegisterCallback(SYSUTIL_EVENT_SLOT0, on_system, NULL);
	if (msgDialogOpen2(MSG_DIALOG_NORMAL | MSG_DIALOG_BTN_TYPE_OK, text, on_button, NULL, NULL) != 0)
		return;
	for (i = 0; i < SHOWN_FOR && !answered; i++) {
		gcmResetFlipStatus();
		if (gcmSetFlip(gcm, i & 1) != 0)
			break;
		rsxFlushBuffer(gcm);
		gcmSetWaitFlip(gcm);
		for (wait = 0; wait < 500 && gcmGetFlipStatus() != 0; wait++)
			usleep(200);
		sysUtilCheckCallback();
	}
	msgDialogAbort();
}

/* ------------------------------------------------------------------------------------------------- */

static const char *what_to_do(s32 code)
{
	if (code == (s32)0x80010003) /* no such system call */
		return "Cobra does not run on this PS3.\n\n"
		       "Custom firmware: turn Cobra on in its toolbox and restart the PS3.\n"
		       "PS3HEN: enable HEN first, then open PS3Upload again.";
	if (code == COBRA_SLOT_TAKEN)
		return "All six places for plugins are taken.\n\n"
		       "Take one out of /dev_hdd0/boot_plugins.txt, restart the PS3 and open PS3Upload again.";
	return "Restart the PS3 and open PS3Upload again. If this comes back, install PS3Upload.pkg again.";
}

static int finish(const char *text, s32 code)
{
	static char message[400];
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
	if (code) { /* last: should this fail, the rest is done */
		snprintf(message, sizeof(message), "PS3Upload could not start.\n\n%s\n\n(%s, 0x%08x)", what_to_do(code), text, (unsigned)code);
		show(message);
	}
	return code ? 1 : 0;
}

int main(void)
{
	sysFSStat st;
	u32 slot;
	s32 r = 0;

	sysLv2FsMkdir("/dev_hdd0/tmp/ps3upload", 0777);
	slot = cobra_find_plugin(LOADER);
	if (slot && sysLv2FsStat(RUNNING, &st) == 0) {
		/* Also when its file is newer by now: the helper puts that in its place, in a quiet menu. */
		write_whole(AGAIN, "", 0);
		return finish("the loader runs already", 0);
	}
	if (slot) { /* it ended itself after a bad start, or is from before 0.0.5 */
		r = cobra_unload_plugin(slot);
		if (r != 0)
			return finish("the loader that is running does not stop: restart the PS3", r);
		sleep(1);
	}
	slot = cobra_load_into_free_slot(LOADER, &r);
	return finish(slot ? "the loader was started" : "the loader was not started", slot ? 0 : r);
}
