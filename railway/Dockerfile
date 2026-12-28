FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node src/ ./src/
USER node
ENV NODE_ENV=production
CMD ["node", "src/server.mjs"]
