# Adapted from Sustain's backend Dockerfile. Build from the repo root:
#   docker build -f apps/api/Dockerfile -t truenorth-api .
# One image, two ECS commands: `node apps/api/dist/index.js` (api) and `node apps/api/dist/worker.js` (worker).
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace=@turnnorth/shared --workspace=@turnnorth/api --include-workspace-root
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build --workspace=@turnnorth/shared && npm run build --workspace=@turnnorth/api

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace=@turnnorth/shared --workspace=@turnnorth/api --omit=dev && npm cache clean --force
COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/apps/api/dist apps/api/dist
USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]
