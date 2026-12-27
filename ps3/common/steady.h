/* Seconds that only go forward, for "how long ago". The PS3's clock is no good for that: somebody may set it. */
#pragma once

#ifdef SHIM_H
#define steady_seconds() shim_steady_seconds()
#else
#include <ppu-asm.h>
#include <sys/systime.h>
static inline u64 steady_seconds(void)
{
	return __gettime() / sysGetTimebaseFrequency();
}
#endif
