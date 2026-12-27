FROM node:24-bookworm-slim AS build
WORKDIR /workspace

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

ENV PRISMA_SKIP_POSTINSTALL_GENERATE=1
RUN npm ci --include=dev

COPY apps/api ./apps/api
COPY apps/web ./apps/web

ARG VITE_API_URL=http://localhost:4000
ARG VITE_WS_URL=ws://localhost:4000
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build npm run prisma:generate --workspace=apps/api
RUN VITE_API_URL=${VITE_API_URL} VITE_WS_URL=${VITE_WS_URL} npm run build

# Release job image: run once before rolling out the API image.
FROM build AS migrate
CMD ["npm", "run", "prisma:migrate:deploy", "--workspace=apps/api"]

# API runtime: production dependencies plus the generated Prisma 6 client.
FROM node:24-bookworm-slim AS api
WORKDIR /workspace
ENV NODE_ENV=production
ENV PRISMA_SKIP_POSTINSTALL_GENERATE=1

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci --omit=dev

COPY --from=build /workspace/node_modules/.prisma/client ./node_modules/.prisma/client
COPY --from=build /workspace/apps/api/dist ./apps/api/dist

EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]

# Static frontend runtime. Set VITE_API_URL and VITE_WS_URL at image build time.
FROM nginx:alpine AS web
COPY --from=build /workspace/apps/web/dist/ /usr/share/nginx/html/
