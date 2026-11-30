# Se construye desde la raíz del monorepo:
#   docker build -f apps/api/Dockerfile .
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# Los package.json de todos los workspaces, para que el lockfile cuadre
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w @secop/shared -w @secop/api --include-workspace-root --omit=dev --ignore-scripts
COPY packages/shared packages/shared
COPY apps/api/src apps/api/src
WORKDIR /app/apps/api
EXPOSE 8080
ENV PORT=8080
CMD ["node", "src/main.js"]
