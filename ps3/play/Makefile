TARGET := play
include ../common/plugin.mk

# -lio: a controller of our own. The rest: functions of the XMB that the SDK does not know.
LIBS := -lio $(LIBS)
STUB := $(PSL1GHT)/ppu/share/prx-stub
$(TARGET).prx: build/paf.o
build/paf.o: stub/paf/exports.h stub/paf/config.h
	@mkdir -p build
	$(CC) $(MACHDEP) -mregnames -mcpu=cell -D__ASSEMBLY__ -Wa,-mcell -iquote stub/paf $(LIBPSL1GHT_INC) -c $(STUB)/exports.S -o build/paf-calls.o
	$(CC) -w -iquote stub/paf $(LIBPSL1GHT_INC) -S -m32 $(STUB)/libexport.c -o build/paf-library.s
	$(CC) -c build/paf-library.s -o build/paf-library.o
	$(PREFIX)ld -r build/paf-calls.o build/paf-library.o -o $@
