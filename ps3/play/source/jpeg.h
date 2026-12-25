/* Makes a JPEG of a picture that comes sixteen lines at a time, so that the menu fits through the PS3's Wi-Fi:
 * a picture of 640x360 takes 460 KB as it is, and about a tenth of that so. The plainest kind of JPEG: colours at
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
/* What each of the 64 numbers is divided by, in zigzag order (the standard's table at 70 %). */
static const u8 losses[64] = {
	10, 7, 7, 8, 7, 6, 10, 8, 8, 8, 11, 10, 10, 11, 14, 24,
	16, 14, 13, 13, 14, 29, 21, 22, 17, 24, 35, 31, 37, 36, 34, 31,
	34, 33, 38, 43, 55, 47, 38, 41, 52, 41, 33, 34, 48, 65, 49, 52,
	57, 59, 62, 62, 62, 37, 46, 68, 73, 67, 60, 72, 55, 61, 62, 59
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
/* 8192 / 2 * cos((2x + 1) u pi / 16), the first line divided by the root of 2. */
static const short waves[8][8] = {
	{ 2896, 2896, 2896, 2896, 2896, 2896, 2896, 2896 },
	{ 4017, 3406, 2276, 799, -799, -2276, -3406, -4017 },
	{ 3784, 1567, -1567, -3784, -3784, -1567, 1567, 3784 },
	{ 3406, -799, -4017, -2276, 2276, 4017, 799, -3406 },
	{ 2896, -2896, -2896, 2896, 2896, -2896, -2896, 2896 },
	{ 2276, -4017, 799, 3406, -3406, -799, 4017, -2276 },
	{ 1567, -3784, 3784, -1567, -1567, 3784, -3784, 1567 },
	{ 799, -2276, 3406, -4017, 4017, -3406, 2276, -799 },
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
static u32 strip[STRIP][LINE]; /* 0x00RRGGBB */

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

static void jpeg_block(const int in[64], int part)
{
	int half[64], v[64];
	int u, x, y, i, zeros = 0, d;
	u32 n;

	for (y = 0; y < 8; y++)
		for (u = 0; u < 8; u++) {
			int sum = 0;

			for (x = 0; x < 8; x++)
				sum += in[y * 8 + x] * waves[u][x];
			half[y * 8 + u] = (sum + 128) >> 8;
		}
	for (i = 0; i < 64; i++) {
		int at = zigzag[i], by = losses[i] << 18, sum = 0;

		for (y = 0; y < 8; y++)
			sum += half[y * 8 + at % 8] * waves[at / 8][y];
		v[i] = (sum < 0 ? sum - by / 2 : sum + by / 2) / by;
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

/* The sixteen lines in `strip`. */
static int jpeg_strip(u32 width)
{
	static int bright[4][64], blue[64], red[64];
	u32 left, x, y;
	int i;

	for (left = 0; left < width; left += 16) {
		memset(blue, 0, sizeof(blue));
		memset(red, 0, sizeof(red));
		for (y = 0; y < 16; y++)
			for (x = 0; x < 16; x++) {
				u32 at = left + x < width ? left + x : width - 1, c = strip[y][at];
				int r = c >> 16 & 255, g = c >> 8 & 255, b = c & 255, small = (y / 2) * 8 + x / 2;

				bright[(y / 8) * 2 + x / 8][(y % 8) * 8 + x % 8] = ((77 * r + 150 * g + 29 * b + 128) >> 8) - 128;
				blue[small] += -43 * r - 85 * g + 128 * b;
				red[small] += 128 * r - 107 * g - 21 * b;
			}
		for (i = 0; i < 64; i++) {
			blue[i] = (blue[i] + 512) >> 10;
			red[i] = (red[i] + 512) >> 10;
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
