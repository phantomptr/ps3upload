/* XXH64 (Yann Collet's, seed 0): finds every fault of a cable, a drive or its memory, and takes the PS3 a small part
 * of the time that reading the drive takes. It is no protection against somebody who means harm. */
#ifndef PS3UPLOAD_SUM_H
#define PS3UPLOAD_SUM_H

#include <string.h>
#include <ppu-types.h>

typedef struct {
	u64 lane[4], total;
	u8 rest[32];
	u32 have;
} sum_state;

#define SUM_1 0x9E3779B185EBCA87ULL
#define SUM_2 0xC2B2AE3D27D4EB4FULL
#define SUM_3 0x165667B19E3779F9ULL
#define SUM_4 0x85EBCA77C2B2AE63ULL
#define SUM_5 0x27D4EB2F165667C5ULL

static inline u64 sum_turn(u64 v, int by) { return v << by | v >> (64 - by); }

/* Its numbers are little-endian; the PS3 is not. */
static inline u64 sum_u64(const u8 *p)
{
	u64 v;

	memcpy(&v, p, 8);
#if __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
	v = __builtin_bswap64(v);
#endif
	return v;
}

static inline u64 sum_u32(const u8 *p) { return (u64)p[0] | (u64)p[1] << 8 | (u64)p[2] << 16 | (u64)p[3] << 24; }

static inline u64 sum_round(u64 lane, u64 in) { return sum_turn(lane + in * SUM_2, 31) * SUM_1; }

static inline void sum_begin(sum_state *s)
{
	memset(s, 0, sizeof(*s));
	s->lane[0] = SUM_1 + SUM_2;
	s->lane[1] = SUM_2;
	s->lane[3] = 0 - SUM_1;
}

static inline void sum_stripes(sum_state *s, const u8 *p, u32 n)
{
	u64 a = s->lane[0], b = s->lane[1], c = s->lane[2], d = s->lane[3];

	for (; n >= 32; n -= 32, p += 32) {
		a = sum_round(a, sum_u64(p));
		b = sum_round(b, sum_u64(p + 8));
		c = sum_round(c, sum_u64(p + 16));
		d = sum_round(d, sum_u64(p + 24));
	}
	s->lane[0] = a;
	s->lane[1] = b;
	s->lane[2] = c;
	s->lane[3] = d;
}

static inline void sum_add(sum_state *s, const void *data, u32 n)
{
	const u8 *p = data;

	s->total += n;
	if (s->have > 0) {
		u32 take = 32 - s->have < n ? 32 - s->have : n;

		memcpy(s->rest + s->have, p, take);
		s->have += take;
		p += take;
		n -= take;
		if (s->have < 32)
			return;
		sum_stripes(s, s->rest, 32);
		s->have = 0;
	}
	sum_stripes(s, p, n);
	s->have = n % 32;
	memcpy(s->rest, p + (n - s->have), s->have);
}

static inline u64 sum_end(const sum_state *s)
{
	const u8 *p = s->rest;
	u32 n = s->have;
	u64 h = SUM_5;
	int i;

	if (s->total >= 32) {
		h = sum_turn(s->lane[0], 1) + sum_turn(s->lane[1], 7) + sum_turn(s->lane[2], 12) + sum_turn(s->lane[3], 18);
		for (i = 0; i < 4; i++)
			h = (h ^ sum_round(0, s->lane[i])) * SUM_1 + SUM_4;
	}
	h += s->total;
	for (; n >= 8; n -= 8, p += 8)
		h = sum_turn(h ^ sum_round(0, sum_u64(p)), 27) * SUM_1 + SUM_4;
	if (n >= 4) {
		h = sum_turn(h ^ sum_u32(p) * SUM_1, 23) * SUM_2 + SUM_3;
		p += 4;
		n -= 4;
	}
	for (; n > 0; n--, p++)
		h = sum_turn(h ^ *p * SUM_5, 11) * SUM_1;
	h = (h ^ h >> 33) * SUM_2;
	h = (h ^ h >> 29) * SUM_3;
	return h ^ h >> 32;
}

/* 16 digits and the end. */
static inline char *sum_text(u64 v, char *out)
{
	int i;

	for (i = 15; i >= 0; i--, v >>= 4)
		out[i] = "0123456789abcdef"[v & 15];
	out[16] = 0;
	return out;
}

#endif
