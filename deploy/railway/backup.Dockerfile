# The nightly encrypted database backup on Railway (docs/operations.md#off-site-backups, "On Railway").
# Railway builds this file only for the backup service, whose Dockerfile path points here; the other
# services keep Railway's own builder. It holds PostgreSQL 18's pg_dump (the database's own major
# version: an older pg_dump refuses to dump a newer server) and Node.js for scripts/db/backup.mjs.

# 1. The backup script's packages (age-encryption, aws4fetch), installed without running any install
#    scripts: nothing is built here.
FROM node:22-trixie-slim AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

# 2. The official PostgreSQL 18 image for its pg_dump, with Node.js copied in from step 1.
FROM postgres:18-trixie
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY scripts/db ./scripts/db
# The image's own entry point would start a database server; this job only runs the backup. /data is
# the service's volume: it keeps the note of the last monthly copy between runs.
ENTRYPOINT []
CMD ["node", "scripts/db/backup.mjs", "--out", "/data/backups"]
