/* Whether the PS3 is in its menu and nothing else starts, runs or ends. Measured on a PS3 (2026-12-25) from the press on
 * an app: after 1.8 s the XMB puts its explore_plugin away, after 2.9 s it takes the video memory from us, and only
 * after 3.2 s does the running mode say that something runs. On the way back the mode says "menu" before the memory
 * is there again, and explore_plugin comes 6 s later. So explore_plugin is the one that warns in time; the others are
 * for what starts without it going away: game_plugin (installs), bdp_plugin (discs with films), videoplayer_plugin. */
#pragma once

#include <vsh/vsh.h>

#include "steady.h"

/* The mode says "menu" some 6 s before the XMB has put its parts together again after a game. Looking for them walks
 * through the very list that it changes, so for so long after a game nobody of us looks (a PS3 restarted about 15 s after
 * a game was closed, three times; whether this was why is not known). Counted from the first time the mode is "menu" again. */
#define MENU_RESTS 7
static volatile s32 menu_away;
static volatile u64 menu_since;

/* Something runs, or ends just now. */
static inline void menu_goes(void)
{
	menu_since = 0;
	__sync_synchronize();
	menu_away = 1;
}

/* Whether the menu puts its parts together. Costs next to nothing while nothing ran. */
static inline int menu_comes_back(void)
{
	u64 now;

	if (!menu_away)
		return 0;
	now = steady_seconds() + 1;
	if (!menu_since)
		menu_since = now;
	if (now - menu_since < MENU_RESTS)
		return 1;
	menu_away = 0;
	return 0;
}

static inline int menu_is_calm(void)
{
	if (vshmain_get_running_mode() != VSH_RUNNING_XMB) {
		menu_goes();
		return 0;
	}
	if (menu_comes_back())
		return 0;
	return vshmain_get_running_mode() == VSH_RUNNING_XMB && paf_view_find("game_plugin") == 0 && paf_view_find("bdp_plugin") == 0
	       && paf_view_find("videoplayer_plugin") == 0 && paf_view_find("explore_plugin") != 0;
}
