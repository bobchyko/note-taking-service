# Multi-stage build: compile with dev dependencies, then ship only compiled code, production
# dependencies and migrations, running as an unprivileged user.

FROM node:24-alpine AS build
WORKDIR /app
# Dependencies are copied first so this layer is reused until the lockfile changes.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine AS production-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# Read at startup by dist/db/migrate.js.
COPY drizzle ./drizzle
USER node
EXPOSE 3000
# The alpine image has no curl, so Node makes the request.
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=10 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Node is started directly, not through npm, so it receives SIGTERM and can shut down cleanly.
CMD ["node", "dist/server.js"]
