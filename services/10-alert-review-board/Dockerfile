FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js store.js amap_proxy.js .env.example ./
COPY public ./public
ENV BOARD_PORT=3047 BOARD_ONLY=1
EXPOSE 3047 3147
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:3047/api/reports/daily >/dev/null 2>&1 || exit 1
CMD ["node", "server.js"]
