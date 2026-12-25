.PHONY: check engine client app run demo test-scripts security

check: ## Everything CI checks
	cd engine && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
	cd client && npm run build && npm test
	$(MAKE) test-scripts

test-scripts: ## The scripts' tests, and one version everywhere
	node --test scripts/issue-evidence.test.mjs scripts/release/*.test.mjs scripts/site-*.test.mjs
	python3 scripts/release/verify-ios-ipa.py --self-test
	python3 scripts/update-version.py --check

security: ## Known holes in what we use, licenses, pinned actions, secrets in the history
	scripts/security-scan.sh

client: ## The app's page, which the engine serves
	cd client && npm install && npm run build

engine: client
	cd engine && cargo build --release -p ps3upload-engine

app: ## The desktop app and its installers
	cd client && npm install && npx tauri build

run: client ## The app in a browser: http://127.0.0.1:19510
	cd engine && cargo run -p ps3upload-engine

demo: ## A pretend PS3 on this computer (FTP 2121, web 8093)
	cd engine && cargo run -p ps3upload-fake -- ../output/fake-ps3
