/* Whether the PS3 is in its menu and nothing else starts, runs or ends. The XMB loads a part of its own for each of
 * these before it hands the screen and its memory over: game_plugin for games, apps and installs, bdp_plugin for
 * discs with films, videoplayer_plugin for video files. */
#pragma once

#include <vsh/vsh.h>

static inline int menu_is_calm(void)
{
	return vshmain_get_running_mode() == VSH_RUNNING_XMB && paf_view_find("game_plugin") == 0 && paf_view_find("bdp_plugin") == 0
	       && paf_view_find("videoplayer_plugin") == 0 && paf_view_find("explore_plugin") != 0;
}
