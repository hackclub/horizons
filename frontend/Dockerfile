FROM node:24-alpine AS base
COPY --from=oven/bun:1.5.0-alpine /usr/local/bin/bun /usr/local/bin/bun

FROM base AS builder

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/
RUN bun install --frozen-lockfile --filter frontend

COPY frontend ./frontend
RUN cd frontend && bun run build

FROM base AS deps

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/
RUN bun install --frozen-lockfile --filter frontend --production

FROM node:24-alpine

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/frontend/node_modules ./frontend/node_modules
COPY --from=builder /app/frontend/package.json ./frontend/
COPY --from=builder /app/frontend/build ./frontend/build

WORKDIR /app/frontend

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["node", "./build/index.js"]
