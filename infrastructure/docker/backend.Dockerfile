# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci

COPY backend/tsconfig.json ./
COPY backend/src ./src

RUN npm run build


# One-shot database migration image
FROM builder AS migrations

COPY backend/migrations ./migrations

CMD ["./node_modules/.bin/node-pg-migrate", "up", "--migrations-dir", "migrations"]


# Production application image
FROM node:22-alpine AS production

ENV NODE_ENV=production
WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

RUN mkdir -p /app/var/document-storage \
    && chown -R node:node /app

USER node

EXPOSE 8000

CMD ["node", "dist/server.js"]
