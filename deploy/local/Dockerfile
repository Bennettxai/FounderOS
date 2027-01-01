# syntax=docker/dockerfile:1.7
# FounderOS local box: the API image for deploy/local/compose.yml. The Go
# server in the local build (no fos_hosted tag), serving the web build itself,
# so this Mac's FounderOS app keeps local operator mode: Terminals, agent
# harnesses (Claude Code, Codex) and the Usage reader. The harnesses still run
# on the Mac, in the app's PTY daemon; this server only drives them over the
# harness bridge.
#
# Build from the repo root (the compose file does):
#   docker build -f deploy/local/Dockerfile -t founderos-local-api .
#
# The base images are deploy/onebox/Dockerfile.api's, pinned by the same
# digests; update both together. Never run this image on a hosted box: the
# hosted recipe is deploy/onebox.

# ---- 1. The web build (web/dist) --------------------------------------------
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# The one file outside web/ the bundle imports (src/canvas/testing/kinds.ts).
COPY contracts/canvas/kinds.json /src/contracts/canvas/kinds.json
# The bundle only: npm run build also typechecks web/'s tests, which import
# files from across the repo (contracts/, scripts/fos/, Go testdata); the
# gate runs that typecheck (scripts/fos/gate22, step web).
RUN npx vite build

# ---- 2. The server ------------------------------------------------------------
FROM golang:1.26.12-alpine@sha256:d8fb4fff81351d1107e8cf6e1e542e556dcb78bb55e70631c65813e4a4e685dd AS server
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-trimpath
COPY desktop/backend-go/go.mod desktop/backend-go/go.sum ./
RUN go mod download
COPY desktop/backend-go/ ./
RUN go build -ldflags="-s -w" -o /out/server ./cmd/server

# ---- 3. Runtime ---------------------------------------------------------------
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN apk add --no-cache ca-certificates tzdata \
 && addgroup -g 10001 -S founderos \
 && adduser -u 10001 -S -G founderos -h /app -s /sbin/nologin founderos \
 && mkdir -p /data/storage \
 && chown -R 10001:10001 /data
WORKDIR /app
COPY --from=server --chown=root:root /out/server /app/server
COPY --from=web --chown=root:root /src/web/dist /app/web
ENV FOS_WEB_DIR=/app/web \
    FOS_STORAGE=local \
    FOS_STORAGE_DIR=/data/storage \
    SERVER_PORT=8801 \
    GIN_MODE=release
USER 10001:10001
EXPOSE 8801
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD wget -qO /dev/null http://127.0.0.1:8801/health || exit 1
ENTRYPOINT ["/app/server"]
