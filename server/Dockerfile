# Moodle+ MCP server image. Build context = repository root (see fly.toml and .dockerignore).
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app

COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev && npm cache clean --force

# Moodle client + sync logic shared with the Moodle+ apps
COPY src/main/moodle-client.js src/main/sync.js src/main/
COPY server/src server/src

USER node
EXPOSE 8080
CMD ["node", "server/src/index.js"]
