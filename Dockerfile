# syntax=docker/dockerfile:1
# Pinned by digest (spec §4). Dependabot (.github/dependabot.yml) bumps both FROM lines together;
# it can't follow an ARG in FROM, so the image is written out in full in each.
FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
WORKDIR /app
RUN npm install -g pnpm@12.15.0 && npm cache clean --force
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod

FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS run
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8090 DATABASE_PATH=/data/landfall.db
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN printf '#!/bin/sh\nexec node /app/dist/server/cli.js "$@"\n' > /usr/local/bin/landfall \
	&& chmod 755 /usr/local/bin/landfall \
	&& mkdir -p /data && chown node:node /data
# The commit this image was built from, shown in Settings → General and the startup log.
# `pnpm dc` and CI pass it; declared last so a new commit doesn't invalidate the layers above.
ARG LANDFALL_COMMIT=
ENV LANDFALL_COMMIT=$LANDFALL_COMMIT
USER node
VOLUME /data
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
	CMD node -e "fetch('http://127.0.0.1:8090/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/main.js"]
