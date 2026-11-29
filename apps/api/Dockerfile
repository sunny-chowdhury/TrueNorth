# Build from the repo root: docker build -f apps/api/Dockerfile .
# One image, two commands: api (default CMD) and worker (node apps/api/dist/worker.js).
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=@truenorth/shared --workspace=@truenorth/api --include-workspace-root=false
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build --workspace=@truenorth/shared && npm run build --workspace=@truenorth/api

FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace=@truenorth/shared --workspace=@truenorth/api --include-workspace-root=false \
  && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
USER node
EXPOSE 4000
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
CMD ["node", "apps/api/dist/index.js"]
