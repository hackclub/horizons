FROM node:24-alpine AS base
COPY --from=oven/bun:1.5.0-alpine /usr/local/bin/bun /usr/local/bin/bun

FROM base AS builder

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/
RUN bun install --frozen-lockfile --filter admin

COPY admin ./admin
RUN cd admin && bun run build

FROM base AS deps

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/
RUN bun install --frozen-lockfile --filter admin --production

FROM node:24-alpine

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/admin/node_modules ./admin/node_modules
COPY --from=builder /app/admin/package.json ./admin/
COPY --from=builder /app/admin/build ./admin/build

WORKDIR /app/admin

ENV NODE_ENV=production
ENV PORT=3000
ENV PROTOCOL_HEADER=x-forwarded-proto
ENV HOST_HEADER=x-forwarded-host

EXPOSE 3000

CMD ["node", "./build/index.js"]
