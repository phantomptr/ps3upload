/* Games: what runs, starting and closing one, and disc images. Part of main.c. The XMB does the starting: its
 * explore_plugin is told, by the names in the menu's files (category_game.xml), to go to an item and press it. */

#define EXPLORE_COMMAND 6 /* of explore_plugin's 1 */
#define GAME_EXIT 3       /* of game_plugin's 1: to the menu */
#define GAME_INFO 8
#define GAMES "/dev_hdd0/game/"
#define APP_HOME "/app_home"
#define APP_HOME_GAME "/app_home/PS3_GAME"
#define MENU_FILE "/dev_flash/vsh/resource/explore/xmb/category_game.xml"
/* So long a game must have been running before anything of its is asked for: while it starts, the XMB moves its parts. */
#define SETTLED 8

/* Nobody asked for so long: another game may have started meanwhile. */
#define FORGOTTEN 60

/* What runs, asked for once and kept while the same process runs. */
static struct { u64 since, seen; u32 asked, process; char id[16], title[64]; } running;
/* When a game was told to end, and which one: nothing of its is asked for any more until the menu is there. One that
 * stays all the same may be told again after a while. */
#define ENDS_WITHIN 60
static struct { u64 since; u32 process; } ending;

static u64 seconds(void)
{
	return steady_seconds() + 1; /* never 0: that is "not yet" */
}

/* Whether the same game has been running for some seconds. What is known of another one is forgotten. */
static int is_settled(void)
{
	u64 now = seconds();
	u32 process;

	if (vshmain_get_running_mode() != VSH_RUNNING_GAME) {
		memset(&running, 0, sizeof(running));
		ending.since = 0;
		return 0;
	}
	menu_goes();
	process = vshmain_get_game_process_id();
	if (ending.since && ending.process == process && now - ending.since < ENDS_WITHIN)
		return 0;
	ending.since = 0;
	if (!running.since || process != running.process || now - running.seen > FORGOTTEN) {
		memset(&running, 0, sizeof(running));
		running.since = now;
		running.process = process;
	}
	running.seen = now;
	return now - running.since >= SETTLED;
}

/* The game's own part of the XMB. Only when is_settled(), and only when it is needed: a game that ends takes it away. */
static u32 game_interface(void)
{
	u32 plugin = paf_view_find("game_plugin");

	return plugin ? paf_plugin_get_interface(plugin, 1) : 0;
}

static void keep(char *to, u32 size, const u8 *from)
{
	u32 i;

	for (i = 0; i + 1 < size && from[i]; i++)
		to[i] = from[i] < ' ' ? ' ' : (char)from[i];
	to[i] = 0;
}

static void learn(session *c, u32 interface)
{
	u8 *info = c->block;

	if (running.asked)
		return;
	memset(info, 0, 1024);
	xmb_call(interface, GAME_INFO, COBRA_PTR(info), 0, 0);
	keep(running.id, 10, info + 4);
	keep(running.title, sizeof(running.title), info + 0x14);
	running.asked = 1;
}

static void say_what_runs(session *c)
{
	u32 interface = is_settled() && !running.asked ? game_interface() : 0, mode = vshmain_get_running_mode();

	if (interface)
		learn(c, interface);
	if (mode == VSH_RUNNING_XMB)
		say(c, menu_is_calm() ? "200 menu" : "200 busy");
	else if (running.asked)
		say(c, "200 game %s %s", running.id[0] ? running.id : "-", running.title);
	else
		say(c, "200 game");
}

static int still_there(session *c)
{
	return !vshPluginShouldStop(&listener) && !vshPluginShouldStop(&c->thread);
}

static int is_there(const char *path)
{
	sysFSStat st;

	return sysLv2FsStat(path, &st) == 0;
}

/* `id`: the game that somebody agreed to close, or nothing. */
static void close_game(session *c, const char *id)
{
	u32 interface, i;
	int settled = is_settled();
	u64 until = seconds() + SETTLED + 2;

	/* One that has just started, or that nobody asked about: a moment more. */
	while (!settled && seconds() < until && vshmain_get_running_mode() == VSH_RUNNING_GAME && still_there(c)) {
		sysUsleep(250 * 1000);
		settled = is_settled();
	}
	if (vshmain_get_running_mode() == VSH_RUNNING_XMB) {
		say(c, "200 menu");
		return;
	}
	interface = settled ? game_interface() : 0;
	if (interface && *id) {
		learn(c, interface);
		if (strcmp(running.id, id) != 0) {
			say(c, "550 Another game runs by now: %s", running.title);
			return;
		}
	}
	if (!interface) {
		say(c, "550 It cannot be closed from here now. When it has just started, try again in a moment; a PS1 or PSP game and a film are closed with the PS button");
		return;
	}
	ending.process = running.process;
	ending.since = seconds();
	menu_goes();
	xmb_call(interface, GAME_EXIT, 0, 0, 0);
	/* Only the mode is looked at: the XMB comes back during this. */
	for (i = 0; i < 80 && still_there(c); i++) {
		sysUsleep(250 * 1000);
		if (vshmain_get_running_mode() == VSH_RUNNING_XMB) {
			menu_comes_back(); /* counts from here */
			say(c, "200 menu");
			return;
		}
	}
	say(c, "550 The game did not close. Hold the PS button on the controller and choose Quit Game");
}

/* After a game was closed the menu needs some 7 s until all of it is back. 0: something else is open there. */
static int menu_comes(session *c)
{
	u32 i;

	for (i = 0; i < 80 && !menu_is_calm() && vshmain_get_running_mode() == VSH_RUNNING_XMB && still_there(c); i++)
		sysUsleep(250 * 1000);
	if (menu_is_calm())
		return 1;
	say(c, "550 The PS3 is not in its menu; close what is open there");
	return 0;
}

static int tell_menu(const char *what)
{
	/* Looked for every time: the menu puts it away when something starts. */
	u32 plugin = menu_is_calm() ? paf_view_find("explore_plugin") : 0;
	u32 interface = plugin ? paf_plugin_get_interface(plugin, 1) : 0;

	if (!interface)
		return -1;
	xmb_call(interface, EXPLORE_COMMAND, COBRA_PTR(what), 0, 0);
	sysUsleep(300 * 1000);
	return 0;
}

/* Presses an item of the Game column. */
static void press(session *c, const char *item)
{
	/* The menu may read them after the call. */
	static const char close_lists[] = "close_all_list", column[] = "focus_category game", push[] = "exec_push";
	u32 i;

	if (tell_menu(close_lists) != 0 || tell_menu(column) != 0 || tell_menu(item) != 0 || !still_there(c) || tell_menu(push) != 0) {
		say(c, "550 The PS3 is not in its menu; close what is open there");
		return;
	}
	for (i = 0; i < 60 && still_there(c); i++) {
		if (!menu_is_calm()) {
			say(c, "200 started");
			return;
		}
		sysUsleep(250 * 1000);
	}
	say(c, "550 The PS3 did not start it. Look at the TV, or start it there in the Game column");
}

static void start_disc(session *c)
{
	static const char item[] = "focus_segment_index seg_device";
	u32 i, real, seen;

	if (!menu_comes(c))
		return;
	/* Not every kind has a folder: a PS1 disc may have none. */
	disc_types(&real, &seen);
	for (i = 0; i < 40 && !seen && still_there(c); i++) {
		sysUsleep(250 * 1000);
		disc_types(&real, &seen);
	}
	if (!seen) {
		say(c, "550 There is no disc");
		return;
	}
	for (i = 0; i < 12 && !is_dir(DISC_PLACE) && still_there(c); i++)
		sysUsleep(250 * 1000);
	for (i = 0; is_dir(DISC_PLACE) && i < 40 && !is_there(DISC_ICON) && still_there(c); i++)
		sysUsleep(250 * 1000);
	press(c, item);
}

/* A game on the internal drive, through the menu's item for the folder /app_home: Cobra shows it the game's. */
static void start_game(session *c)
{
	static const char item[] = "focus_segment_index seg_gamedebug";
	const char *id = c->path + sizeof(GAMES) - 1;
	static char at[64], file[96];
	u64 read = 0;
	s32 fd, r;

	if (strncmp(c->path, GAMES, sizeof(GAMES) - 1) != 0 || strchr(id, '/') || strlen(c->path) >= sizeof(at)) {
		say(c, "550 This is not a game on the internal drive");
		return;
	}
	strcpy(at, c->path);
	snprintf(file, sizeof(file), "%s/USRDIR/EBOOT.BIN", at);
	if (!is_there(file)) {
		say(c, "550 There is nothing to start in this folder");
		return;
	}
	if (!menu_comes(c))
		return;
	if (sysLv2FsOpen(MENU_FILE, SYS_O_RDONLY, &fd, 0, NULL, 0) == 0) {
		r = sysLv2FsRead(fd, c->block, DATA_SIZE - 1, &read);
		sysLv2FsClose(fd);
		c->block[r == 0 ? read : 0] = 0;
		if (read > 0 && !strstr((char *)c->block, "seg_gamedebug")) {
			say(c, "550 The menu of this firmware has no item that PS3Upload can start games with. Start it on the PS3");
			return;
		}
	}
	cobra_map_path(APP_HOME, NULL);
	cobra_map_path(APP_HOME_GAME, NULL);
	r = cobra_map_path(APP_HOME_GAME, at);
	if (r != 0) {
		say(c, "550 The PS3 does not let PS3Upload start games (0x%08x)", (u32)r);
		return;
	}
	sysUsleep(1000 * 1000);
	press(c, item);
}

static void do_game(session *c, char *rest)
{
	if (!strcmp(rest, "ask"))
		say_what_runs(c);
	else if (!strcmp(rest, "close") || !strncmp(rest, "close ", 6))
		close_game(c, rest[5] ? rest + 6 : "");
	else if (!strcmp(rest, "disc"))
		start_disc(c);
	else if (!strncmp(rest, "start ", 6) && resolve(c, rest + 6) == 0)
		start_game(c);
	else
		say(c, "501 ask, close, disc, or start and a game's folder");
}

/* ---- disc images -------------------------------------------------------------------------------- */

static const char *const disc_names[DISC_KINDS] = { "none", "ps3", "ps2", "ps2", "ps1", "bd", "dvd" };
/* The type of the disc that was in the drive when the tray "opened" last. */
static u32 disc_before;

static void eject(void)
{
	u32 seen;

	disc_types(&disc_before, &seen);
	disc_event(4, 0);
	disc_event(8, 0);
}

static void insert(void)
{
	u64 was = (u64)disc_before << 32;
	u32 seen;

	disc_types(&disc_before, &seen);
	disc_event(7, 0);
	disc_event(3, was);
}

/* The drive is empty afterwards for the PS3, whatever is in it. */
static void take_out(session *c)
{
	disc_state *s = (disc_state *)c->block;
	u32 real, seen, i;

	disc_types(&real, &seen);
	/* A game that another program shows as a disc, from a folder: it would hide the new one. */
	cobra_map_path(DISC_PLACE "/PS3_GAME", NULL);
	cobra_map_path(DISC_PLACE, NULL);
	cobra_map_path("/" DISC_PLACE, NULL);
	eject();
	for (i = 0; seen && i < 12 && is_dir(DISC_PLACE); i++)
		sysUsleep(250 * 1000);
	if (disc_loaded(s) != DISC_NONE)
		disc_put_away();
	sysLv2FsUnlink(DISC_ICON);
	sysUsleep(20 * 1000);
}

/* A disc in the drive itself comes back. */
static void put_back(void)
{
	u32 real, seen;

	disc_types(&real, &seen);
	if (real || disc_before)
		insert();
}

/* "ps3 /dev_hdd0/PS3ISO/a.iso"; of a PS1 or PS2 disc with music: "ps1 0,1200,8000 <file>", where its tracks start. */
static void load_disc(session *c, u32 kind, char *rest)
{
	/* The start of the block is take_out()'s. */
	disc_track *tracks = (disc_track *)(c->block + 2048);
	u32 *files = (u32 *)(c->block + 3072);
	char *names = (char *)c->block + 4096;
	u32 count = 0, parts = 1, n, i;
	sysFSStat st;
	s32 r;

	memset(tracks, 0, 1024);
	while (*rest >= '0' && *rest <= '9' && count < DISC_TRACKS) {
		tracks[count].start = (u32)take_number(&rest);
		tracks[count].control = count ? 0x10 : 0x14; /* the first has the game, the others are music */
		tracks[count].number = count + 1;
		count++;
		if (*rest == ',')
			rest++;
	}
	if (count == 0) {
		tracks[0].control = 0x14;
		tracks[0].number = 1;
		count = 1;
	}
	if (*rest != '/' || resolve(c, rest) != 0 || !may_change(c->path) || is_dir(c->path) || sysLv2FsStat(c->path, &st) != 0 || st.st_size <= 4096) {
		say(c, "550 This is not a disc image on the PS3");
		return;
	}
	if (!menu_comes(c))
		return;
	n = strlen(c->path);
	strcpy(names, c->path);
	files[0] = NARROW(names);
	if (n > 2 && !strcmp(c->path + n - 2, ".0"))
		for (; parts < DISC_PARTS; parts++) {
			char *name = names + parts * (PATH_SIZE + 8);

			strcpy(name, c->path);
			snprintf(name + n - 1, 4, "%u", parts);
			if (!is_there(name))
				break;
			files[parts] = NARROW(name);
		}
	take_out(c);
	sysUsleep(1000 * 1000);
	r = disc_load(kind, files, parts, tracks, count);
	sysUsleep(20 * 1000);
	if (r != 0) {
		put_back();
		say(c, "550 The PS3 did not take this disc image (0x%08x)", (u32)r);
		return;
	}
	insert();
	/* The PS3 looks at it now. A PS1 or PS2 disc shows up in the menu without a folder of its own. */
	for (i = 0; i < 40 && !is_dir(DISC_PLACE) && still_there(c); i++)
		sysUsleep(250 * 1000);
	say(c, "200 %s", is_dir(DISC_PLACE) || kind == DISC_PS1 || kind == DISC_PS2_DVD ? "loaded" : "unseen");
}

static void do_disc(session *c, char *rest)
{
	static const struct { const char *word; u32 kind; } kinds[] = {
		{ "ps3 ", DISC_PS3 }, { "ps2 ", DISC_PS2_DVD }, { "ps1 ", DISC_PS1 }, { "bd ", DISC_BD }, { "dvd ", DISC_DVD },
	};
	u32 i;

	if (!strcmp(rest, "ask")) {
		disc_state *s = (disc_state *)c->block;
		u32 kind = disc_loaded(s), real, seen;

		s->path[PATH_SIZE - 1] = 0;
		disc_types(&real, &seen);
		if (kind != DISC_NONE)
			say(c, "200 %s %s", disc_names[kind], s->path);
		else
			say(c, seen ? "200 real" : "200 none");
		return;
	}
	if (!strcmp(rest, "out")) {
		if (!menu_comes(c))
			return;
		take_out(c);
		put_back();
		say(c, "200 out");
		return;
	}
	for (i = 0; i < sizeof(kinds) / sizeof(*kinds); i++)
		if (!strncmp(rest, kinds[i].word, strlen(kinds[i].word))) {
			load_disc(c, kinds[i].kind, rest + strlen(kinds[i].word));
			return;
		}
	say(c, "501 ask, out, or ps3, ps2, ps1, bd or dvd and a file");
}
