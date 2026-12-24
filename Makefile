.PHONY: check engine client app run demo

check: ## Everything CI checks
	cd engine && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
	cd client && npm run build && npm test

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
