# =============================================================================
# BusinessOS — Project Makefile
# Usage: make <target>
# Run `make help` to see all available targets.
# =============================================================================

.DEFAULT_GOAL := help
SHELL         := /bin/bash

# Colours for terminal output
BOLD  := \033[1m
RESET := \033[0m
GREEN := \033[32m
CYAN  := \033[36m

.PHONY: help
help: ## Show this help message
	@printf '$(BOLD)BusinessOS — available targets:$(RESET)\n\n'
	@awk 'BEGIN {FS = ":.*##"} /^[a-zA-Z_-]+:.*##/ { printf "  $(CYAN)%-20s$(RESET) %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@printf '\n'

# =============================================================================
# Setup
# =============================================================================

.PHONY: onboard
onboard: ## First local source setup: initialize, start, and verify everything
	@bash scripts/onboard.sh

.PHONY: setup
setup: ## First Docker setup: auto-generate secrets, pull images, start stack
	@bash scripts/setup.sh

.PHONY: dev
dev: ## Start all services (build if needed), follow logs
	@docker compose up -d --build
	@docker compose logs -f

# =============================================================================
# Local dev (no Docker) — backend + frontend + Electron on host
# Ports come from frontend/.env.development.local (BACKEND_PORT, FRONTEND_PORT).
# =============================================================================

.PHONY: dev-local
dev-local: ## Start backend + frontend + Electron locally (no Docker)
	@bash scripts/dev-local.sh start

# =============================================================================
# OptimalEngine (Elixir) — the live engine BusinessOS proxies to
# =============================================================================
# Starts the canonical Elixir OptimalEngine with an empty local runtime data
# root. Listens on http://localhost:4200 — match the URL set in
# desktop/backend-go/.env (OPTIMAL_ENGINE_URL).
#
# First run installs Elixir deps (mix deps.get) which can take a minute.
# Subsequent runs are instant.

.PHONY: optimal-engine
optimal-engine: ## Start the Elixir OptimalEngine on http://localhost:4200
	@cd optimal-engine && \
		(test -d deps || mix deps.get) && \
		mkdir -p ../.run/optimal-engine-data/.optimal && \
		OPTIMAL_ENGINE_ROOT=$$(pwd)/../.run/optimal-engine-data \
		OPTIMAL_ENGINE_DB=$$(pwd)/../.run/optimal-engine-data/.optimal/index.db \
		OPTIMAL_API_ENABLED=true \
		mix run --no-halt

.PHONY: optimal-reindex
optimal-reindex: ## Reindex the Elixir engine's nodes after manual MD edits
	@cd optimal-engine && \
		OPTIMAL_ENGINE_ROOT=$$(pwd)/../.run/optimal-engine-data \
		OPTIMAL_ENGINE_DB=$$(pwd)/../.run/optimal-engine-data/.optimal/index.db \
		mix optimal.index

.PHONY: optimal-engine-stop
optimal-engine-stop: ## Stop any Elixir engine listening on :4200
	@PID=$$(lsof -ti :4200); \
		if [ -n "$$PID" ]; then echo "stopping $$PID"; kill $$PID; \
		else echo "no engine on :4200"; fi

# --- OptimalEngine source sync (git subtree) ----------------------------------
# The optimal-engine/ directory is a git subtree of Miosa-osa/OptimalEngine.
# Use these targets to keep it in sync with the standalone Elixir repo when
# you work on it in ~/code/OptimalEngine.
.PHONY: optimal-engine-pull
optimal-engine-pull: ## Pull upstream Elixir engine changes into optimal-engine/
	@echo "→ fetching optimal-engine-elixir/main…"
	@git fetch optimal-engine-elixir main
	@echo "→ merging into optimal-engine/ (squashed)…"
	@git subtree pull --prefix=optimal-engine optimal-engine-elixir main --squash

.PHONY: optimal-engine-push
optimal-engine-push: ## Push optimal-engine/ fixes back upstream to Miosa-osa/OptimalEngine
	@echo "→ pushing optimal-engine/ → optimal-engine-elixir/main"
	@git subtree push --prefix=optimal-engine optimal-engine-elixir main

.PHONY: dev-local-stop
dev-local-stop: ## Stop the local dev stack
	@bash scripts/dev-local.sh stop

.PHONY: dev-local-restart
dev-local-restart: ## Restart the local dev stack
	@bash scripts/dev-local.sh restart

.PHONY: dev-local-status
dev-local-status: ## Show local dev stack status
	@bash scripts/dev-local.sh status

.PHONY: dev-local-verify
dev-local-verify: ## Prove the local stack is ready, including database and schema
	@bash scripts/dev-local.sh verify

.PHONY: dev-local-logs
dev-local-logs: ## Tail logs from local dev stack (Ctrl-C to exit)
	@bash scripts/dev-local.sh logs

.PHONY: test-dev-local-launcher
test-dev-local-launcher: ## Test clean local infrastructure bootstrap and env preservation
	@/bin/bash scripts/tests/dev-local-bootstrap-test.sh

.PHONY: verify-oss-projection
verify-oss-projection: ## Verify an already-projected public working tree
	@bash scripts/verify-oss-projection.sh

.PHONY: up
up: ## Start all services in the background
	@docker compose up -d

.PHONY: down
down: ## Stop all services (preserves volumes)
	@docker compose down

.PHONY: restart
restart: ## Restart all services
	@docker compose restart

# =============================================================================
# Build
# =============================================================================

.PHONY: build
build: ## Build all Docker images
	@docker compose build

.PHONY: build-backend
build-backend: ## Build only the backend image
	@docker compose build backend

.PHONY: build-frontend
build-frontend: ## Build only the frontend image
	@docker compose build frontend

.PHONY: rebuild
rebuild: ## Force rebuild all images (no cache)
	@docker compose build --no-cache

# =============================================================================
# Logs & Status
# =============================================================================

.PHONY: logs
logs: ## Follow logs from all services
	@docker compose logs -f

.PHONY: logs-backend
logs-backend: ## Follow backend logs only
	@docker compose logs -f backend

.PHONY: logs-frontend
logs-frontend: ## Follow frontend logs only
	@docker compose logs -f frontend

.PHONY: logs-db
logs-db: ## Follow postgres logs only
	@docker compose logs -f postgres

.PHONY: status
status: ## Show service health status
	@docker compose ps

# =============================================================================
# Testing
# =============================================================================

.PHONY: test
test: test-backend test-frontend ## Run all tests

.PHONY: test-backend
test-backend: ## Run Go backend tests
	@echo ""
	@printf '$(BOLD)Running Go tests...$(RESET)\n'
	@cd desktop/backend-go && go test ./... -count=1

.PHONY: test-frontend
test-frontend: ## Run SvelteKit frontend tests
	@echo ""
	@printf '$(BOLD)Running frontend tests...$(RESET)\n'
	@cd frontend && pnpm test

.PHONY: test-backend-verbose
test-backend-verbose: ## Run Go tests with verbose output
	@cd desktop/backend-go && go test ./... -count=1 -v

.PHONY: doctor
doctor: ## Run backend production-readiness preflight checks
	@cd desktop/backend-go && go run ./cmd/doctor

# =============================================================================
# Database
# =============================================================================

.PHONY: db-shell
db-shell: ## Open a psql shell inside the postgres container
	@docker compose exec postgres psql -U $${POSTGRES_USER:-postgres} -d $${POSTGRES_DB:-business_os}

.PHONY: db-schema-check
db-schema-check: ## Verify the database has the runtime schema required by the app
	@cd desktop/backend-go && go run ./scripts/db/verify_schema_contract.go

.PHONY: check-schema
check-schema: ## Verify schema.sql builds clean from empty AND is idempotent (drift guard)
	@./scripts/check-schema.sh

# =============================================================================
# Cleanup
# =============================================================================

.PHONY: clean
clean: ## Stop containers and remove volumes (DESTROYS all local data)
	@printf '$(BOLD)Removing containers and volumes...$(RESET)\n'
	@docker compose down -v
	@printf '$(GREEN)Done$(RESET)\n'

.PHONY: clean-images
clean-images: ## Remove locally built BusinessOS images
	@docker rmi businessos-backend:local businessos-frontend:local 2>/dev/null || true
	@printf '$(GREEN)Local images removed$(RESET)\n'

# =============================================================================
# Shortcuts
# =============================================================================

.PHONY: shell-backend
shell-backend: ## Open a shell inside the running backend container
	@docker compose exec backend sh

.PHONY: shell-frontend
shell-frontend: ## Open a shell inside the running frontend container
	@docker compose exec frontend sh

.PHONY: urls
urls: ## Print service URLs
	@bash scripts/print-urls.sh

# =============================================================================
# FounderOS (SPEC X04)
# =============================================================================

.PHONY: fos-dev
fos-dev: ## FounderOS stack: Postgres, Redis, OE (auth on), Go API, web/ on :5300, Electron
	@bash scripts/fos/dev.sh start

.PHONY: fos-app
fos-app: ## FounderOS on a production build: the fos-dev stack, with the Go server serving web/dist on :8801 (W02-09, W02-21)
	@FOS_WEB_MODE=build bash scripts/fos/dev.sh start

# The packaged app (npm run make in desktop/) against the same stack (W02-21).
FOS_BACKEND_PORT ?= 8801
FOS_PACKAGED_APP ?= desktop/out/FounderOS-darwin-arm64/FounderOS.app/Contents/MacOS/FounderOS

.PHONY: fos-app-packaged
fos-app-packaged: ## The packaged FounderOS.app on the fos-app stack (the Go server serves web/dist on :8801)
	@FOS_WEB_MODE=build FOS_HEADLESS=1 bash scripts/fos/dev.sh start
	@test -x "$(FOS_PACKAGED_APP)" || { echo "fos-app-packaged: no packaged app at $(FOS_PACKAGED_APP); run npm run make in desktop/"; exit 1; }
	@FOUNDEROS_API_URL=http://127.0.0.1:$(FOS_BACKEND_PORT) nohup "$(FOS_PACKAGED_APP)" > .run/packaged-app.log 2>&1 & echo "FounderOS.app started on http://127.0.0.1:$(FOS_BACKEND_PORT) (log: .run/packaged-app.log)"

# The local box (deploy/local): the same server in containers, the app on this Mac.
.PHONY: fos-box fos-box-server fos-box-app fos-box-stop fos-box-status fos-box-logs
fos-box: ## FounderOS in containers (api, oe, postgres, redis), then the app on this Mac; needs only Docker and Node
	@bash scripts/fos/box up
fos-box-server: ## The containers only; open http://127.0.0.1:8801 in a browser
	@bash scripts/fos/box server
fos-box-app: ## (Re)open the app against the running containers
	@bash scripts/fos/box app
fos-box-stop: ## Close the app and stop the containers (data stays in the volumes)
	@bash scripts/fos/box stop
fos-box-status: ## The containers' state and the app's
	@bash scripts/fos/box status
fos-box-logs: ## Follow the containers' logs
	@bash scripts/fos/box logs

.PHONY: fos-stop
fos-stop: ## Stop the FounderOS stack
	@bash scripts/fos/dev.sh stop

.PHONY: fos-status
fos-status: ## Show the FounderOS stack (and whether OE auth is on)
	@bash scripts/fos/dev.sh status

# W14: Brody's phone (docs/founderos/PHONE.md). Push keys go into .env.fos
# (mode 600, never printed); dev.sh maps them to upstream's VAPID_* on the
# next start. CONTACT is the mailto: (or https:) push services may write to.
.PHONY: fos-push-keys
fos-push-keys: ## W14-23: Web Push keys into .env.fos (CONTACT=mailto:you@example.com; ROTATE=1 replaces them)
	@cd desktop/backend-go && go run ./internal/founderos/notify/cmd/fos-vapid $(if $(CONTACT),-contact "$(CONTACT)") $(if $(ROTATE),-rotate)

.PHONY: fos-phone-check
fos-phone-check: ## W14-32: the Tailscale Serve recipe's checks (loopback, one handler, Funnel off, PWA files, CSRF); KEYS=1 checks the push keys
	@scripts/fos/phone-check $(if $(KEYS),--keys)

# W13: the BusinessOS desktop, served by the Go server on 127.0.0.1:5273
.PHONY: fos-desktop
fos-desktop: ## W13-01: the BusinessOS desktop's FounderOS build into frontend/build (stop upstream's Svelte dev server first)
	@cd frontend && ELECTRON_BUILD=true VITE_FOS_SAME_ORIGIN=1 npx vite build
	@scripts/fos/desktop-build-check

# W13-26: Canopy on 127.0.0.1:9190 (its own database; the shared secret in .env.fos)
.PHONY: fos-canopy-dev
fos-canopy-dev: ## Canopy: canopy-db.sh, its app build when missing, mix ecto.migrate, then the backend on 127.0.0.1:9190
	@bash scripts/fos/dev.sh canopy

.PHONY: fos-canopy-stop
fos-canopy-stop: ## Stop Canopy
	@bash scripts/fos/dev.sh canopy-stop

.PHONY: fos-canopy-verify
fos-canopy-verify: ## Check the vendored Canopy and the running one (loopback only, 401 without the secret)
	@bash scripts/fos/canopy-verify --live http://127.0.0.1:9190 --proxy http://127.0.0.1:$(FOS_BACKEND_PORT)

# Content Lab service (M03 §6.2; services/content-lab, the CINTEL fork)
.PHONY: fos-lab-up
fos-lab-up: ## Content Lab on its own Supabase (needs Docker and the supabase CLI)
	@command -v docker >/dev/null || { echo "fos-lab-up: Docker is not installed (use make fos-lab-dev)"; exit 1; }
	@command -v supabase >/dev/null || { echo "fos-lab-up: the supabase CLI is not installed (use make fos-lab-dev)"; exit 1; }
	@supabase start --workdir services/content-lab
	@npm --prefix services/content-lab run bootstrap
	@npm --prefix services/content-lab run build && (cd services/content-lab && nohup node dist/main > ../../.run/content-lab.log 2>&1 & echo $$! > ../../.run/content-lab.pid)
	@for i in $$(seq 1 30); do curl -sf -m 2 http://127.0.0.1:3001/api/v1/health >/dev/null && exit 0; sleep 1; done; echo "fos-lab-up: the service did not answer"; exit 1

.PHONY: fos-lab-dev
fos-lab-dev: ## Content Lab without Docker: fos_cintel_dev on the local Postgres, then the service
	@npm --prefix services/content-lab run db:local
	@test -f services/content-lab/.env || { echo "fos-lab-dev: create services/content-lab/.env from .env.example with the two URLs above, INTERNAL_API_KEY (32+ chars) and placeholder SUPABASE_* values"; exit 1; }
	@mkdir -p .run && npm --prefix services/content-lab run build && (cd services/content-lab && nohup node dist/main > ../../.run/content-lab.log 2>&1 & echo $$! > ../../.run/content-lab.pid)
	@for i in $$(seq 1 30); do curl -sf -m 2 http://127.0.0.1:3001/api/v1/health >/dev/null && exit 0; sleep 1; done; echo "fos-lab-dev: the service did not answer (see .run/content-lab.log)"; exit 1

.PHONY: fos-lab-down
fos-lab-down: ## Stop the Content Lab service (and its Supabase when running)
	@[ -f .run/content-lab.pid ] && kill $$(cat .run/content-lab.pid) 2>/dev/null; rm -f .run/content-lab.pid
	@command -v supabase >/dev/null && supabase stop --workdir services/content-lab || true

.PHONY: fos-lab-reset
fos-lab-reset: ## Reset the Content Lab database (local only), then bootstrap
	@command -v supabase >/dev/null && { supabase db reset --workdir services/content-lab && npm --prefix services/content-lab run bootstrap; } || npm --prefix services/content-lab run db:local

.PHONY: fos-lab-verify
fos-lab-verify: ## Check the Content Lab service (health, details, loopback, key)
	@bash scripts/fos/lab-verify
