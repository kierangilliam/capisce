FROM node:22-bookworm-slim AS frontend
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY resources/ resources/
COPY tsconfig.json vite.config.ts ./
RUN npm run build

FROM rust:1-bookworm AS backend
WORKDIR /app

COPY Cargo.toml Cargo.lock ./
COPY src/ src/
COPY database/ database/
COPY resources/views/ resources/views/

RUN cargo build --release --locked

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN mkdir -p /data

COPY --from=backend /app/target/release/capiscehub /usr/local/bin/capiscehub
COPY --from=frontend /app/public/build /app/public/build
COPY resources/views /app/resources/views
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV APP_NAME="Capisce Hub" \
    APP_ENV=production \
    APP_DEBUG=false \
    SERVER_HOST=0.0.0.0 \
    DB_CONNECTION=sqlite \
    DATABASE_URL="sqlite:///data/capiscehub.sqlite?mode=rwc&journal_mode=wal&synchronous=normal&busy_timeout=5000" \
    SESSION_DRIVER=database \
    CACHE_STORE=database \
    QUEUE_CONNECTION=database \
    LOG_CHANNEL=stderr \
    RUN_MIGRATIONS=true

EXPOSE 8080
VOLUME ["/data"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
