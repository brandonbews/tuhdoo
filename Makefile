CARGO ?= $(shell command -v cargo 2>/dev/null || echo $$HOME/.cargo/bin/cargo)
PNPM ?= pnpm

.PHONY: build build-web build-rust test lint fmt check clean

build: build-web build-rust

build-web:
	$(PNPM) --dir web build

build-rust:
	$(CARGO) build --workspace

test:
	$(CARGO) test --workspace

lint:
	$(CARGO) fmt --all -- --check
	$(CARGO) clippy --workspace --all-targets -- -D warnings
	$(PNPM) --dir web typecheck

fmt:
	$(CARGO) fmt --all

check: lint test build

clean:
	$(CARGO) clean
	rm -rf web/dist
