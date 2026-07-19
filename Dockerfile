FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY index.html vite.config.ts tsconfig.json tsconfig.app.json tsconfig.server.json ./
COPY src ./src
COPY shared ./shared
COPY public ./public
COPY scripts/check-pmtiles.mjs ./scripts/

RUN node scripts/check-pmtiles.mjs && npm run build:client

FROM nginx:1.27-alpine AS runtime

COPY nginx/00-forwarded.conf /etc/nginx/conf.d/00-forwarded.conf
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
