TARGET := play
include ../common/plugin.mk

# -lio: a controller of our own. The rest: one function of the XMB's settings library.
LIBS := -lio $(LIBS)
STUB := $(PSL1GHT)/ppu/share/prx-stub
$(TARGET).prx: build/vsh_call.o build/xsetting.o
build/vsh_call.o: source/vsh_call.S
	@mkdir -p build
	$(CC) $(MACHDEP) -mregnames -c $< -o $@
build/xsetting.o: stub/xsetting/exports.h stub/xsetting/config.h
	@mkdir -p build
	$(CC) $(MACHDEP) -mregnames -mcpu=cell -D__ASSEMBLY__ -Wa,-mcell -iquote stub/xsetting $(LIBPSL1GHT_INC) -c $(STUB)/exports.S -o build/xsetting-calls.o
	$(CC) -w -iquote stub/xsetting $(LIBPSL1GHT_INC) -S -m32 $(STUB)/libexport.c -o build/xsetting-library.s
	$(CC) -c build/xsetting-library.s -o build/xsetting-library.o
	$(PREFIX)ld -r build/xsetting-calls.o build/xsetting-library.o -o $@
