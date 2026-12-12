# Образ Playwright уже содержит Chromium и системные библиотеки той же версии, что в package.json.
FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /app
ENV NODE_ENV=production \
    KASPI_SESSION_FILE=/data/kaspi-storage-state.json \
    PORT=8787
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
# /data — постоянный диск: там живёт файл сессии, чтобы не входить заново после перезапуска.
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "src/index.js"]
