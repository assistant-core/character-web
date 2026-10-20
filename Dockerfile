# ============================================
# Stage 1: Builder — bundle the web app
# ============================================
FROM node:24-alpine AS builder

WORKDIR /app

RUN --mount=type=cache,target=/root/.npm \
    --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=package-lock.json,target=package-lock.json \
    npm ci

COPY . .
RUN npx vite build

# ============================================
# Stage 2: Production — broker + static files
# ============================================
# The broker uses only Node built-ins, so no node_modules ship.
FROM node:24-alpine

ENV NODE_ENV=production

WORKDIR /app

COPY package.json ./
COPY server ./server
COPY --from=builder /app/dist ./dist

USER node

EXPOSE 3040

CMD ["node", "server/index.ts"]
