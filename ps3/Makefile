# Everything for the PS3. Needs the SDK: scripts/install-ps3-sdk.sh.
#   dist/PS3Upload.pkg   install it on the PS3 once and open it: it starts the loader
#   dist/loader.sprx     the loader alone: the engine puts a newer one into the app over the network
#   dist/play.sprx       the controller for the computer; the helper starts it when it is wanted
#   dist/helper.sprx     PS3Upload sends it to the loader; the engine is built with it inside
VERSION := $(shell sed -n 's/^.define VERSION "\(.*\)"/\1/p' helper/source/main.c)
LOADER_VERSION := $(shell sed -n 's/^.define VERSION "\(.*\)"/\1/p' loader/source/main.c)

PLAY_VERSION := $(shell sed -n 's/^.define VERSION "\(.*\)"/\1/p' play/source/main.c)

all: dist
dist:
	$(MAKE) -C helper
	$(MAKE) -C play
	$(MAKE) -C payload-hello
	$(MAKE) -C setup
	mkdir -p dist
	cp helper/helper.sprx dist/helper.sprx
	cp play/play.sprx dist/play.sprx
	cp setup/PS3Upload.gnpdrm.pkg dist/PS3Upload.pkg
	cp loader/loader.sprx dist/loader.sprx
	printf '%s' '$(VERSION)' > dist/helper.version
	printf '%s' '$(PLAY_VERSION)' > dist/play.version
	printf '%s' '$(LOADER_VERSION)' > dist/loader.version
test: ## On this computer, without the SDK
	python3 test/test_loader.py
	python3 test/test_helper.py
	python3 test/test_play.py
clean:
	for d in play helper payload-hello loader setup; do $(MAKE) -C $$d clean; done
	rm -rf dist
.PHONY: all dist test clean
