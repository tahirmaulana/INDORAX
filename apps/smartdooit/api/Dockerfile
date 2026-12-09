FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/smartdooit/package.json apps/smartdooit/package.json
COPY apps/smartdooit/api/package.json apps/smartdooit/api/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN npm ci

COPY apps/smartdooit/api/src apps/smartdooit/api/src
COPY apps/smartdooit/api/tsconfig.json apps/smartdooit/api/tsconfig.json
RUN npm run build --workspace @indoraxx/smartdooit-api

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/smartdooit/api/package.json ./apps/smartdooit/api/package.json
COPY --from=build /app/apps/smartdooit/api/dist ./apps/smartdooit/api/dist

EXPOSE 3001

CMD ["node", "apps/smartdooit/api/dist/index.js"]
