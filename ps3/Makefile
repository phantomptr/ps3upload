# Everything for the PS3. Needs the SDK: scripts/install-ps3-sdk.sh.
#   dist/PS3Upload.pkg   install it on the PS3 once and open it: it starts the loader
#   dist/helper.sprx     PS3Upload sends it to the loader; the engine is built with it inside
VERSION := $(shell sed -n 's/^.define VERSION "\(.*\)"/\1/p' helper/source/main.c)

all: dist
dist:
	$(MAKE) -C helper
	$(MAKE) -C payload-hello
	$(MAKE) -C setup
	mkdir -p dist
	cp helper/helper.sprx dist/helper.sprx
	cp setup/PS3Upload.gnpdrm.pkg dist/PS3Upload.pkg
	printf '%s' '$(VERSION)' > dist/helper.version
test: ## On this computer, without the SDK
	python3 test/test_loader.py
	python3 test/test_helper.py
clean:
	for d in helper payload-hello loader setup; do $(MAKE) -C $$d clean; done
	rm -rf dist
.PHONY: all dist test clean
