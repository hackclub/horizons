FROM node:24-alpine AS base
COPY --from=oven/bun:1.5.0-alpine /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/

FROM base AS builder
RUN bun install --frozen-lockfile --filter gateway
COPY gateway/ ./gateway/
RUN cd gateway && bun run build

FROM base AS deps
RUN bun install --frozen-lockfile --filter gateway --production

FROM node:24-alpine AS runner
WORKDIR /app/gateway
ENV NODE_ENV=production
ENV PORT=3000
ENV USER_SERVICE_URL=http://unified-service:3002
ENV MAIL_SERVICE_URL=http://unified-service:3002
ENV UI_SERVICE_URL=http://lark-ui:5173

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 expressapp

COPY --from=deps --chown=expressapp:nodejs /app/node_modules /app/node_modules
COPY --from=deps --chown=expressapp:nodejs /app/gateway/node_modules ./node_modules
COPY --from=builder --chown=expressapp:nodejs /app/gateway/dist ./dist
COPY --from=builder --chown=expressapp:nodejs /app/gateway/package.json ./package.json

USER expressapp

EXPOSE 3000

CMD ["node", "dist/main.js"]
