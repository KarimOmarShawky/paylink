# ---- Build stage: install everything and compile TypeScript ----
FROM node:24-slim AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---- Runtime stage: production dependencies + compiled output only ----
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
# The migration runner discovers SQL beside its compiled JavaScript.
# TypeScript does not copy .sql files, so copy migrations and seed
# explicitly; future numbered migrations are included automatically.
COPY src/lib/migrations/*.sql ./dist/lib/migrations/
COPY demo ./demo

# Run as the built-in non-root user.
USER node

EXPOSE 3000
CMD ["node", "dist/main.js"]
