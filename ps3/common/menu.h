/* Whether the PS3 is in its menu and nothing else starts, runs or ends. Measured on a PS3 (2026-12-25) from the press on
 * an app: after 1.8 s the XMB puts its explore_plugin away, after 2.9 s it takes the video memory from us, and only
 * after 3.2 s does the running mode say that something runs. On the way back the mode says "menu" before the memory
 * is there again, and explore_plugin comes 6 s later. So explore_plugin is the one that warns in time; the others are
 * for what starts without it going away: game_plugin (installs), bdp_plugin (discs with films), videoplayer_plugin. */
#pragma once

#include <vsh/vsh.h>

static inline int menu_is_calm(void)
{
	return vshmain_get_running_mode() == VSH_RUNNING_XMB && paf_view_find("game_plugin") == 0 && paf_view_find("bdp_plugin") == 0
	       && paf_view_find("videoplayer_plugin") == 0 && paf_view_find("explore_plugin") != 0;
}
