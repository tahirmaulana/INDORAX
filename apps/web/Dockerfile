FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages

RUN npm ci

ARG VITE_API_URL
ARG VITE_SMARTDOOIT_API_URL=https://smartdooit.maulanataheer.workers.dev/api
ARG VITE_DYNAMIC_ENVIRONMENT_ID

RUN test -n "$VITE_API_URL" \
  && test -n "$VITE_SMARTDOOIT_API_URL" \
  && test -n "$VITE_DYNAMIC_ENVIRONMENT_ID" \
  && npm run build:shared \
  && VITE_API_URL="$VITE_API_URL" \
     VITE_SMARTDOOIT_API_URL="$VITE_SMARTDOOIT_API_URL" \
     VITE_DYNAMIC_ENVIRONMENT_ID="$VITE_DYNAMIC_ENVIRONMENT_ID" \
     npm run build --workspace @indoraxx/web

FROM nginx:alpine

COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html

RUN printf 'ok\n' > /usr/share/nginx/html/healthz

EXPOSE 8080
