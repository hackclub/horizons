FROM node:24-alpine AS base
COPY --from=oven/bun:1.5.0-alpine /usr/local/bin/bun /usr/local/bin/bun

FROM base AS builder
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/
RUN bun install --frozen-lockfile --filter backend
COPY backend/prisma ./backend/prisma
COPY backend/prisma.config.ts ./backend/prisma.config.ts
RUN cd backend && DATABASE_URL=postgresql://build@localhost/build bun run prisma:generate
COPY backend/src ./backend/src
COPY backend/tsconfig*.json ./backend/
COPY backend/nest-cli.json ./backend/
RUN cd backend && bun run build

FROM base AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/
COPY admin/package.json ./admin/
COPY backend/package.json ./backend/
COPY gateway/package.json ./gateway/
RUN bun install --frozen-lockfile --filter backend --production
COPY --from=builder /app/backend/generated ./backend/generated

FROM node:24-alpine AS runner
WORKDIR /app/backend
ENV NODE_ENV=production

COPY --from=deps /app/node_modules /app/node_modules
COPY --from=deps /app/backend/node_modules ./node_modules
COPY --from=builder /app/backend/dist ./dist
COPY --from=builder /app/backend/package.json ./package.json
COPY --from=builder /app/backend/prisma ./prisma
COPY --from=builder /app/backend/prisma.config.ts ./prisma.config.ts

EXPOSE 3002

CMD ["sh", "-c", "if [ \"$RUN_MIGRATIONS\" = \"true\" ]; then npx prisma migrate deploy; fi && node dist/main"]
