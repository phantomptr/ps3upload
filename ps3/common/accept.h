/* Taking connections. When the other side has hung up already (a port check, a cancelled try), the
 * PS3's netAccept fails although the port is fine. Closing the port for that turned everyone away for
 * half a second (seen on a PS3, 2026-12-24). Only a port that fails again and again is broken: that is
 * what a network that went away looks like. */
#pragma once

#define NOBODY (-1)
#define PORT_BROKEN (-2)

static s32 take_client(s32 port, struct sockaddr_in *from)
{
	static int failed;
	socklen_t length = sizeof(*from);
	s32 client;

	memset(from, 0, sizeof(*from));
	client = netAccept(port, (struct sockaddr *)from, &length);
	if (client >= 0) {
		failed = 0;
		return client;
	}
	if (++failed < 10) {
		sysUsleep(20 * 1000);
		return NOBODY;
	}
	failed = 0;
	return PORT_BROKEN;
}
