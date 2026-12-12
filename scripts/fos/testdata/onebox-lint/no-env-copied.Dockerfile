# onebox-lint fixture: fails no-env-copied only (an env file copied in).
# syntax=docker/dockerfile:1.7
# FounderOS one box (W15-11): the API image. The Go server, built with the
# hosted build tag, serving the web build itself (W15-04, FOS_WEB_DIR).
#
# Build from the repo root (the compose file does):
#   docker build -f deploy/onebox/Dockerfile.api -t founderos-api .
# Dockerfile.api.dockerignore beside this file keeps env files, .git and
# local data out of the build context, so no .env reaches the image.
#
# Upstream's desktop/backend-go/Dockerfile is left alone: it pins Go 1.26.4,
# below go.mod's toolchain go1.26.11, so a GOTOOLCHAIN=local build there would
# miss the standard library fixes go.mod asks for.
#
# Every base image is pinned by digest (scripts/fos/onebox-lint). To update
# one, see docs/founderos/HOSTING.md, "Updating the images".

# ---- 1. The web build (web/dist) --------------------------------------------
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# No VITE_FOS_API_URL: the page the Go server sends carries
# <meta name="fos-api" content="same-origin">, so its API is its own origin.
RUN npm run build

# ---- 2. The server ------------------------------------------------------------
FROM golang:1.26.12-alpine@sha256:d8fb4fff81351d1107e8cf6e1e542e556dcb78bb55e70631c65813e4a4e685dd AS server
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-trimpath
COPY desktop/backend-go/go.mod desktop/backend-go/go.sum ./
RUN go mod download
COPY desktop/backend-go/ ./
COPY desktop/backend-go/.env /src/.env
# fos_hosted: no host shell, no host files, no BusinessOS desktop routes, no
# local operator mode and no Canopy (W01-SEC-07a/07d, W13-34).
RUN go build -tags fos_hosted -ldflags="-s -w" -o /out/server ./cmd/server

# ---- 3. Runtime ---------------------------------------------------------------
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN apk add --no-cache ca-certificates tzdata \
 && addgroup -g 10001 -S founderos \
 && adduser -u 10001 -S -G founderos -h /app -s /sbin/nologin founderos
WORKDIR /app
COPY --from=server --chown=root:root /out/server /app/server
COPY --from=web --chown=root:root /src/web/dist /app/web
ENV FOS_WEB_DIR=/app/web \
    SERVER_PORT=8080 \
    GIN_MODE=release
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD wget -qO /dev/null http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["/app/server"]
