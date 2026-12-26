# Builds $(TARGET).sprx, a plugin of the XMB, from source/*.c. Needs the SDK: scripts/install-ps3-sdk.sh.
ifeq ($(strip $(PS3DEV)),)
$(error Set PS3DEV to the SDK, see scripts/install-ps3-sdk.sh)
endif
export PSL1GHT ?= $(PS3DEV)
include $(PSL1GHT)/ppu_rules

BUILDDIR := build
OFILES := $(patsubst source/%.c,build/%.o,$(wildcard source/*.c)) $(patsubst source/%.S,build/%.o,$(wildcard source/*.S))
# The compiler makes stpcpy out of strcpy, and the XMB does not have that.
CFLAGS := -O2 -fno-optimize-strlen -Wall -Wextra -Werror -mcpu=cell $(MACHDEP) -I../common $(LIBPSL1GHT_INC)
# No C library of its own: a plugin uses the XMB's (PSL1GHT's PRX.md, "VSH plugins").
LDFLAGS := $(MACHDEP) -nostdlib -Wl,-Map,build/$(TARGET).map
LIBPATHS := $(LIBPSL1GHT_LIB)
LIBS := -lnet -llv2 -lvsh -lgcc
LD := $(CC)
# PS3HEN refuses a file shorter than its header says, and signing makes it shorter. (Cobra 8.5 takes it.)
SPRX_FLAGS := --pad

.DEFAULT_GOAL := all
all: $(TARGET).sprx
build/%.o: source/%.c $(wildcard ../common/*.h source/*.h)
	@mkdir -p build
	$(CC) $(CFLAGS) -c $< -o $@
build/%.o: source/%.S
	@mkdir -p build
	$(CC) $(MACHDEP) -c $< -o $@
$(TARGET).prx: $(OFILES)
clean:
	rm -rf build $(TARGET).prx $(TARGET).prx.elf $(TARGET).sprx
.PHONY: all clean
.SECONDARY:
