/* The time from the network: one packet to a time server, one back (RFC 4330). No system calls in here. */
#pragma once

#include <string.h>
#include <ppu-types.h>

#define SNTP_SIZE 48
#define SNTP_TO_1970 2208988800u /* its seconds begin in 1900 */

/* `mark`: any number; the answer to this request, and no other, has it in it. */
static inline void sntp_request(u8 out[SNTP_SIZE], u64 mark)
{
	int i;

	memset(out, 0, SNTP_SIZE);
	out[0] = 4 << 3 | 3; /* version 4, a client */
	for (i = 0; i < 8; i++)
		out[40 + i] = mark >> (56 - 8 * i);
}

/* Seconds since 1970, or 0 when this is no good answer to `sent`. */
static inline u64 sntp_answer(const u8 *in, s32 length, const u8 sent[SNTP_SIZE])
{
	u32 s;

	if (length < SNTP_SIZE || (in[0] & 7) != 4 || in[0] >> 6 == 3 /* it does not know itself */ || in[1] == 0 || in[1] > 15
	    || memcmp(in + 24, sent + 40, 8) != 0)
		return 0;
	s = (u32)in[40] << 24 | in[41] << 16 | in[42] << 8 | in[43];
	/* From 2036 on they count from 0 again. */
	return (s >= SNTP_TO_1970 ? (u64)s : (u64)s + (1ull << 32)) - SNTP_TO_1970 + (in[44] >> 7);
}
