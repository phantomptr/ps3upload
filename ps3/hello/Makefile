# `make` builds hello.self. Needs the SDK: scripts/install-ps3-sdk.sh.
ifeq ($(strip $(PS3DEV)),)
$(error Set PS3DEV to the SDK, see scripts/install-ps3-sdk.sh)
endif
export PSL1GHT ?= $(PS3DEV)

TARGET := hello
OFILES := source/main.o
CFLAGS := -O2 -Wall -I$(PS3DEV)/ppu/include -std=gnu99

all: $(TARGET).self

include $(PSL1GHT)/ppu_rules

# Without these the computer's own linker is used, and no PS3 libraries.
LD := $(CC)
LDFLAGS := $(MACHDEP) $(LIBPSL1GHT_LIB)
LIBS := -lrt -llv2

$(TARGET).elf: $(OFILES)

clean:
	rm -rf $(TARGET).self $(TARGET).elf $(OFILES) build

.PHONY: all clean
