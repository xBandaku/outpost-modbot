FROM node:22-slim

WORKDIR /app

# rclone: optional off-VPS backup copies (backup.offsite.type = "rclone"). tar packs the archive.
RUN apt-get update \
    && apt-get install -y --no-install-recommends rclone ca-certificates tar \
    && rm -rf /var/lib/apt/lists/*

# Native @resvg/resvg-js wheels ship as prebuilds; keep the image slim.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY config.json ./

# data/, backups/ and .env are bind-mounted at runtime. Runs as uid 1001 (the VPS user that owns the files).
RUN mkdir -p /app/data /app/rclone /app/backups \
    && chown -R 1001:1001 /app

USER 1001:1001
ENV TZ=America/New_York
ENV NODE_ENV=production
# Web dashboard (reached only through Nginx Proxy Manager on the docker network; no host port).
EXPOSE 8787

CMD ["node", "--env-file=.env", "src/index.js"]
