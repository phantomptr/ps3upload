# Builds PS3Upload.pkg: the app that starts the loader. Needs the SDK: scripts/install-ps3-sdk.sh.
ifeq ($(strip $(PS3DEV)),)
$(error Set PS3DEV to the SDK, see scripts/install-ps3-sdk.sh)
endif
export PSL1GHT ?= $(PS3DEV)

TARGET := PS3Upload
TITLE := PS3Upload
# Four letters and five digits: the PS3 installs anything else into a folder of another name.
APPID := PSUP00001
CONTENTID := UP0001-$(APPID)_00-0000000000000000
ICON0 := ICON0.PNG
PKGFILES := build/files
include $(PSL1GHT)/ppu_rules

BUILDDIR := build
CFLAGS := -O2 -Wall -Wextra -Werror -mcpu=cell $(MACHDEP) -I../common $(LIBPSL1GHT_INC) -DAPPID='"$(APPID)"'
LDFLAGS := $(MACHDEP) $(LIBPSL1GHT_LIB)
LIBS := -lrsx -lgcm_sys -lsysutil -lrt -llv2 -lm # the first three: a message on the TV
LD := $(CC)

.DEFAULT_GOAL := all
all: $(TARGET).pkg
$(TARGET).elf: build/main.o
build/main.o: source/main.c $(wildcard ../common/*.h)
	@mkdir -p build
	$(CC) $(CFLAGS) -c $< -o $@
build/files/USRDIR/loader.sprx: ../loader/loader.sprx
	@mkdir -p $(@D)
	cp $< $@
../loader/loader.sprx: $(wildcard ../loader/source/*.c ../common/*)
	$(MAKE) -C ../loader
# What is behind the menu while PS3Upload is chosen.
build/files/PIC1.PNG: files/PIC1.PNG
	@mkdir -p $(@D)
	cp $< $@
$(TARGET).pkg: build/files/USRDIR/loader.sprx build/files/PIC1.PNG
clean:
	rm -rf build $(TARGET).elf $(TARGET).self $(TARGET).fake.self $(TARGET)*.pkg
.PHONY: all clean
