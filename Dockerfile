# The API image used in production (deploy/compose.yaml). Node runs the TypeScript sources
# directly (type stripping), so there is no build step.
FROM node:26-slim

WORKDIR /app

# Dependencies first, so this layer is reused while package.json and yarn.lock don't change.
# Dev dependencies stay: the Prisma CLI runs the migrations and the generators run below.
COPY package.json yarn.lock ./
# Node images from 25 on ship without yarn (and corepack), so install Yarn 1 (yarn.lock v1) with npm.
RUN npm install -g --no-fund --no-audit yarn@1.22.22 && npm cache clean --force \
  && yarn install --frozen-lockfile --ignore-scripts && yarn cache clean

COPY . .
# Prisma client and GraphQL resolver types (git-ignored, so generated here).
RUN yarn generate && chown -R node:node /app

USER node
ENV NODE_ENV=production
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "src/server.ts"]
