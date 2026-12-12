# Образ Playwright уже содержит Chromium и системные библиотеки той же версии, что в package.json.
FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /app
ENV NODE_ENV=production \
    KASPI_SESSION_FILE=/data/kaspi-storage-state.json \
    KASPI_ROBOT_STATE_FILE=/data/robot-state.json \
    KASPI_CHAT_PROBE_FILE=/data/chat-probe.json \
    PORT=8787
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
# /data — постоянный диск (на Railway: Volume с путём /data): файл сессии и память робота,
# чтобы после перезапуска не входить заново и не отвечать повторно. Директиву VOLUME не
# используем: Railway её запрещает.
RUN mkdir -p /data && chmod 700 /data
EXPOSE 8787
CMD ["node", "src/index.js"]
