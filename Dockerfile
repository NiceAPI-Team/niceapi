FROM node:24-bookworm-slim AS frontend
WORKDIR /build/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/tsconfig.json web/libraries.css web/build.mjs ./
COPY web/src/ src/
COPY web/brand/ brand/
COPY public/qrcode.js /build/public/qrcode.js
COPY THIRD_PARTY_NOTICES.md /build/
RUN npm run check

FROM rust:1.100.1-bookworm AS gateway
WORKDIR /build
COPY Cargo.toml Cargo.lock build.rs ./
COPY gateway/ gateway/
COPY --from=frontend /build/web/dist web/dist
ARG NICEAPI_FEATURES=""
RUN cargo build --release --locked --features "$NICEAPI_FEATURES" && ./target/release/niceapi --version

FROM debian:bookworm-slim
ENV NICEAPI_HOST=0.0.0.0 NICEAPI_PORT=4198 NICEAPI_ORIGIN=http://127.0.0.1:4198 NICEAPI_CONTAINER_LOOPBACK=1 NICEAPI_DATA=/data
RUN mkdir -p /data && chown 10001:10001 /data && chmod 0700 /data
WORKDIR /app
COPY --from=gateway /build/target/release/niceapi /usr/local/bin/niceapi
USER 10001:10001
EXPOSE 4198
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=6s --start-period=10s --retries=3 CMD ["niceapi","--health"]
ENTRYPOINT ["niceapi"]
