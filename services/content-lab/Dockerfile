# =============================================================================
# CINTEL Backend — Multi-stage Docker Build
# Target: NestJS + Fastify on Node 20 Alpine
# Final image target: < 200MB
# =============================================================================

# ---------------------------------------------------------------------------
# Stage 1: Build
# Install ALL deps (including devDeps) so nest build / tsc can run.
# ---------------------------------------------------------------------------
FROM node:20-alpine AS builder

WORKDIR /app

# Copy manifests first for layer-cache efficiency.
COPY package*.json ./

# Install all dependencies (dev included — needed for nest-cli, swc, tsc).
RUN npm ci --ignore-scripts

# Copy source and build artifacts.
COPY . .

# Compile TypeScript → dist/
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: Production
# Copy only the compiled output + production deps; discard everything else.
# ---------------------------------------------------------------------------
FROM node:20-alpine AS production

# Create a non-root user/group for security.
RUN addgroup -g 1001 cintel \
 && adduser -u 1001 -G cintel -s /bin/sh -D cintel

WORKDIR /app

# Copy package manifests.
COPY package*.json ./

# Install production-only dependencies.
RUN npm ci --omit=dev --ignore-scripts

# Copy compiled output from the build stage.
COPY --from=builder /app/dist ./dist

# Switch to non-root user before starting.
USER cintel

# NestJS backend listens on 3001 (configured in main.ts).
EXPOSE 3001

# Health check — matches the /api/v1/health endpoint exposed by HealthModule.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:3001/api/v1/health || exit 1

# Start the compiled application.
CMD ["node", "dist/main"]
