/* Leaves a note on the internal drive and ends. It shows nothing on the TV: whether it ran can be
 * checked from the computer, by reading the file. */
#include <stdio.h>
#include <sys/process.h>

SYS_PROCESS_PARAM(1001, 0x10000)

int main(void)
{
	FILE *f = fopen("/dev_hdd0/tmp/ps3upload-hello.txt", "w");
	if (!f)
		return 1;
	int wrote = fputs("PS3Upload hello: built " __DATE__ " " __TIME__ "\n", f);
	return fclose(f) == 0 && wrote >= 0 ? 0 : 1;
}
