FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NICEAPI_HOST=0.0.0.0 NICEAPI_ORIGIN=http://127.0.0.1:4198 NICEAPI_DATA=/data
RUN mkdir -p /data && chown node:node /data
COPY --chown=node:node package.json ./
COPY --chown=node:node src/ src/
COPY --chown=node:node public/ public/
COPY --chown=node:node scripts/backup.js scripts/check.js scripts/
USER node
EXPOSE 4198
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","scripts/check.js"]
CMD ["node","src/main.js"]
