FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json tsconfig.server.json ./
COPY shared ./shared
COPY server ./server
COPY public/data ./public/data
COPY public/audio ./public/audio
COPY scripts/check-static-assets.mjs ./scripts/check-static-assets.mjs

RUN npm run build:server && npm run check:assets

FROM node:22-alpine AS runtime

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/server-dist ./server-dist
COPY --from=build /app/public/data ./public/data

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server-dist/server/index.js"]
