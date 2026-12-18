# syntax=docker/dockerfile:1

FROM node:24-slim AS web-builder
RUN corepack enable && corepack prepare pnpm@12 --activate
WORKDIR /app/web
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

FROM rust:1-slim-bookworm AS rust-builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/
COPY --from=web-builder /app/web/dist ./web/dist
RUN cargo build --release --bin tuhdoo

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates openssh-client gosu \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 tuhdoo \
    && useradd --system --uid 10001 --gid tuhdoo --create-home --home-dir /home/tuhdoo --shell /usr/sbin/nologin tuhdoo \
    && mkdir -p /data/config /data/state \
    && chown -R tuhdoo:tuhdoo /data
COPY --from=rust-builder /app/target/release/tuhdoo /usr/local/bin/tuhdoo
COPY --chmod=755 deploy/entrypoint.sh /usr/local/bin/tuhdoo-entrypoint
ENV TUHDOO_CONFIG_DIR=/data/config \
    TUHDOO_DATA_DIR=/data/state \
    PORT=7420
VOLUME ["/data"]
EXPOSE 7420
ENTRYPOINT ["/usr/local/bin/tuhdoo-entrypoint"]
CMD ["tuhdoo", "serve", "--hosted"]
