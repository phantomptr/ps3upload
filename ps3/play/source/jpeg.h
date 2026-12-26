/* Makes a JPEG of a picture that comes sixteen lines at a time, so that the menu fits through the PS3's Wi-Fi:
 * half a picture of 640x360 takes 230 KB as it is, and less than a tenth of that so. The plainest kind of JPEG: colours at
 * half the size, one table for the losses and one pair of code tables, both from the standard, for everything.
 *
 * What is ready goes out in parts: two bytes with the length, then the data. A length of 0 ends the picture. */
#pragma once

#define STRIP 16
#define LINE 720 /* the longest */

static const u8 zigzag[64] = {
	0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
	12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
	35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
	58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
};
/* What each of the 64 numbers is divided by, in zigzag order (the standard's table at 88 %). */
static const u8 losses[64] = {
	4, 3, 3, 3, 3, 2, 4, 3, 3, 3, 4, 4, 4, 4, 6, 10,
	6, 6, 5, 5, 6, 12, 8, 9, 7, 10, 14, 12, 15, 14, 14, 12,
	14, 13, 15, 17, 22, 19, 15, 16, 21, 16, 13, 14, 19, 26, 20, 21,
	23, 24, 25, 25, 25, 15, 18, 27, 29, 27, 24, 29, 22, 24, 25, 24
};
/* The standard's codes for brightness: how many of each length, then what they mean. */
static const u8 dc_codes[16 + 12] = {
	0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0,
	0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11
};
static const u8 ac_codes[16 + 162] = {
	0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125,
	1, 2, 3, 0, 4, 17, 5, 18, 33, 49, 65, 6, 19, 81, 97, 7,
	34, 113, 20, 50, 129, 145, 161, 8, 35, 66, 177, 193, 21, 82, 209, 240,
	36, 51, 98, 114, 130, 9, 10, 22, 23, 24, 25, 26, 37, 38, 39, 40,
	41, 42, 52, 53, 54, 55, 56, 57, 58, 67, 68, 69, 70, 71, 72, 73,
	74, 83, 84, 85, 86, 87, 88, 89, 90, 99, 100, 101, 102, 103, 104, 105,
	106, 115, 116, 117, 118, 119, 120, 121, 122, 131, 132, 133, 134, 135, 136, 137,
	138, 146, 147, 148, 149, 150, 151, 152, 153, 154, 162, 163, 164, 165, 166, 167,
	168, 169, 170, 178, 179, 180, 181, 182, 183, 184, 185, 186, 194, 195, 196, 197,
	198, 199, 200, 201, 202, 210, 211, 212, 213, 214, 215, 216, 217, 218, 225, 226,
	227, 228, 229, 230, 231, 232, 233, 234, 241, 242, 243, 244, 245, 246, 247, 248,
	249, 250
};
/* The same as `losses`, to multiply with: 2^20 / (loss * 32 * what `waves` leaves in at that place). */
static const u16 keeps[64] = {
	8192, 7875, 7875, 8360, 5677, 12540, 6967, 6027, 6027, 9289, 8192, 5023, 4799, 5023, 5461, 4171,
	3937, 3555, 4266, 4725, 6951, 5046, 3759, 2787, 3386, 2508, 2148, 5046, 7918, 3118, 2280, 2322,
	1990, 2455, 2910, 6986, 3892, 2439, 2365, 2048, 1689, 2896, 6587, 6493, 2710, 1604, 2085, 2452,
	3952, 4208, 2422, 2123, 2422, 6734, 6598, 2854, 2657, 4399, 6298, 3858, 6871, 9144, 8778, 17936
};

static struct {
	s32 to;
	int failed;
	u32 n, bits, count;
	int before[3];
	u16 dc[256], ac[256];
	u8 dc_size[256], ac_size[256];
	u8 out[2 + 4096];
} jpeg;
static u32 strip[STRIP][LINE]; /* 0x00RRGGBB: nothing above red */

static int send_all(s32 s, const void *data, u32 size);

static void jpeg_flush(void)
{
	if (jpeg.n && !jpeg.failed) {
		jpeg.out[0] = jpeg.n >> 8;
		jpeg.out[1] = jpeg.n;
		jpeg.failed = send_all(jpeg.to, jpeg.out, 2 + jpeg.n) != 0;
	}
	jpeg.n = 0;
}

static void jpeg_byte(u8 b)
{
	if (jpeg.n == sizeof(jpeg.out) - 2)
		jpeg_flush();
	jpeg.out[2 + jpeg.n++] = b;
}

static void jpeg_bytes(const u8 *b, u32 n)
{
	while (n--)
		jpeg_byte(*b++);
}

static void jpeg_bits(u32 value, u32 size)
{
	jpeg.bits = jpeg.bits << size | (value & ((1u << size) - 1));
	jpeg.count += size;
	while (jpeg.count >= 8) {
		u8 b = jpeg.bits >> (jpeg.count - 8);

		jpeg_byte(b);
		if (b == 0xFF)
			jpeg_byte(0);
		jpeg.count -= 8;
	}
}

static void jpeg_table(const u8 *codes, u16 *code, u8 *size)
{
	const u8 *what = codes + 16;
	u32 next = 0, length, i;

	for (length = 1; length <= 16; length++, next <<= 1)
		for (i = 0; i < codes[length - 1]; i++, what++) {
			code[*what] = next++;
			size[*what] = length;
		}
}

static void jpeg_begin(s32 to, u32 width, u32 height)
{
	const u8 size[] = { 0xFF, 0xC0, 0, 17, 8, height >> 8, height, width >> 8, width, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0 };
	static const u8 start[] = { 0xFF, 0xD8, 0xFF, 0xDB, 0, 67, 0 }, dc[] = { 0xFF, 0xC4, 0, 19 + 12, 0x00 }, ac[] = { 0xFF, 0xC4, 0, 19 + 162, 0x10 },
			data[] = { 0xFF, 0xDA, 0, 12, 3, 1, 0, 2, 0, 3, 0, 0, 63, 0 };

	memset(&jpeg, 0, sizeof(jpeg));
	jpeg.to = to;
	jpeg_table(dc_codes, jpeg.dc, jpeg.dc_size);
	jpeg_table(ac_codes, jpeg.ac, jpeg.ac_size);
	jpeg_bytes(start, sizeof(start));
	jpeg_bytes(losses, sizeof(losses));
	jpeg_bytes(size, sizeof(size));
	jpeg_bytes(dc, sizeof(dc));
	jpeg_bytes(dc_codes, sizeof(dc_codes));
	jpeg_bytes(ac, sizeof(ac));
	jpeg_bytes(ac_codes, sizeof(ac_codes));
	jpeg_bytes(data, sizeof(data));
}

/* A number as JPEG writes it: how many bits it has, and these; negative ones less one. */
static u32 jpeg_length(int v)
{
	u32 a = v < 0 ? -v : v, n = 0;

	for (; a; a >>= 1)
		n++;
	return n;
}

/* The cosine transform of eight numbers, `step` apart (Arai, Agui, Nakajima: five multiplications). Each result
 * is larger than it should be by a factor of its own, which `keeps` takes out again. */
static inline void waves(int *v, int step)
{
#define V(i) v[(i) * step]
#define TIMES(x, f) (((x) * (int)((f) * 4096 + 0.5)) >> 12)
	int s0 = V(0) + V(7), d0 = V(0) - V(7), s1 = V(1) + V(6), d1 = V(1) - V(6);
	int s2 = V(2) + V(5), d2 = V(2) - V(5), s3 = V(3) + V(4), d3 = V(3) - V(4);
	int a = s0 + s3, b = s1 + s2, c = s0 - s3, z = TIMES(s1 - s2 + c, 0.707106781), y;

	V(0) = a + b;
	V(4) = a - b;
	V(2) = c + z;
	V(6) = c - z;
	a = d3 + d2;
	b = d2 + d1;
	c = d1 + d0;
	z = TIMES(a - c, 0.382683433);
	a = TIMES(a, 0.541196100) + z;
	c = TIMES(c, 1.306562965) + z;
	b = TIMES(b, 0.707106781);
	y = d0 + b;
	z = d0 - b;
	V(5) = z + a;
	V(3) = z - a;
	V(1) = y + c;
	V(7) = y - c;
#undef TIMES
#undef V
}

/* 64 numbers around 0, four times as large as they are. */
static void jpeg_block(int in[64], int part)
{
	int v[64];
	int i, zeros = 0, d;
	u32 n;

	for (i = 0; i < 8; i++)
		waves(in + 8 * i, 1);
	for (i = 0; i < 8; i++)
		waves(in + i, 8);
	for (i = 0; i < 64; i++) {
		int x = in[zigzag[i]];

		v[i] = x < 0 ? -((-x * keeps[i] + (1 << 19)) >> 20) : (x * keeps[i] + (1 << 19)) >> 20;
	}
	d = v[0] - jpeg.before[part];
	jpeg.before[part] = v[0];
	n = jpeg_length(d);
	jpeg_bits(jpeg.dc[n], jpeg.dc_size[n]);
	jpeg_bits(d < 0 ? d - 1 : d, n);
	for (i = 1; i < 64; i++) {
		if (v[i] == 0) {
			zeros++;
			continue;
		}
		for (; zeros > 15; zeros -= 16)
			jpeg_bits(jpeg.ac[0xF0], jpeg.ac_size[0xF0]);
		n = jpeg_length(v[i]);
		jpeg_bits(jpeg.ac[zeros << 4 | n], jpeg.ac_size[zeros << 4 | n]);
		jpeg_bits(v[i] < 0 ? v[i] - 1 : v[i], n);
		zeros = 0;
	}
	if (zeros)
		jpeg_bits(jpeg.ac[0], jpeg.ac_size[0]);
}

/* The sixteen lines in `strip`. The width is a whole number of 16. */
static int jpeg_strip(u32 width)
{
	static int bright[4][64], blue[64], red[64];
	u32 left, x, y;
	int i;

	for (left = 0; left < width; left += 16) {
		for (y = 0; y < 16; y += 2)
			for (x = 0; x < 16; x += 2) {
				const u32 *c = &strip[y][left + x];
				u32 c0 = c[0], c1 = c[1], c2 = c[LINE], c3 = c[LINE + 1];
				int *to = &bright[(y >> 3) * 2 + (x >> 3)][(y & 7) * 8 + (x & 7)], small = y * 4 + x / 2;
				int r, g, b;

#define BRIGHT(c) (((int)(77 * ((c) >> 16) + 150 * ((c) >> 8 & 255) + 29 * ((c) & 255) + 32) >> 6) - 512)
				to[0] = BRIGHT(c0);
				to[1] = BRIGHT(c1);
				to[8] = BRIGHT(c2);
				to[9] = BRIGHT(c3);
#undef BRIGHT
				r = (c0 >> 16) + (c1 >> 16) + (c2 >> 16) + (c3 >> 16);
				g = (c0 >> 8 & 255) + (c1 >> 8 & 255) + (c2 >> 8 & 255) + (c3 >> 8 & 255);
				b = (c0 & 255) + (c1 & 255) + (c2 & 255) + (c3 & 255);
				blue[small] = (-43 * r - 85 * g + 128 * b + 128) >> 8;
				red[small] = (128 * r - 107 * g - 21 * b + 128) >> 8;
			}
		for (i = 0; i < 4; i++)
			jpeg_block(bright[i], 0);
		jpeg_block(blue, 1);
		jpeg_block(red, 2);
	}
	jpeg_flush();
	return jpeg.failed ? -1 : 0;
}

static int jpeg_end(void)
{
	static const u8 end[2] = { 0xFF, 0xD9 }, nothing[2] = { 0, 0 };

	jpeg_bits(0x7F, 7);
	jpeg_bytes(end, sizeof(end));
	jpeg_flush();
	return jpeg.failed ? -1 : send_all(jpeg.to, nothing, sizeof(nothing));
}
