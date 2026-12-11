# Vanishing Tic Tac Toe - container image for any host (Render, Fly, Cloud Run, a VPS).
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

COPY . .

ENV PORT=8080
EXPOSE 8080

USER node
CMD ["node", "server.js"]
