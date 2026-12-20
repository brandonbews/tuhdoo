CARGO ?= $(shell command -v cargo 2>/dev/null || echo $$HOME/.cargo/bin/cargo)
PNPM ?= pnpm
NPM ?= npm

.PHONY: build build-web build-rust build-site release test lint lint-site fmt check clean

build: build-web build-rust build-site

build-web:
	$(PNPM) --dir web build

build-rust: build-web
	$(CARGO) build --workspace

build-site:
	$(NPM) --prefix site run build

release: build-web
	$(CARGO) build --release --bin tuhdoo
	mkdir -p bin
	rm -f bin/tuhdoo
	cp target/release/tuhdoo bin/tuhdoo

test: build-web
	$(PNPM) --dir web test
	$(CARGO) test --workspace

lint: build-web lint-site
	$(CARGO) fmt --all -- --check
	$(CARGO) clippy --workspace --all-targets -- -D warnings
	$(PNPM) --dir web typecheck

lint-site:
	$(NPM) --prefix site run lint
	$(NPM) --prefix site run typecheck

fmt:
	$(CARGO) fmt --all
	$(NPM) --prefix site run format

check: lint test build

clean:
	$(CARGO) clean
	rm -rf web/dist site/dist bin/tuhdoo
