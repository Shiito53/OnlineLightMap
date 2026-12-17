# Image de production : un seul processus Node sert le site et les connexions en direct, sur le port 3000.

# 1. Construit le site (dist/).
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# 2. Télécharge la base de géolocalisation DB-IP Lite (CC BY 4.0), mise à jour chaque mois.
#    Celle du mois en cours, ou celle du mois précédent si elle n'est pas encore publiée.
#    Reconstruire l'image chaque mois garde la base à jour.
FROM alpine:3 AS geo
RUN for month in $(date +%Y-%m) $(date -d "@$(( $(date +%s) - 2678400 ))" +%Y-%m); do \
      wget -qO /geo.mmdb.gz "https://download.db-ip.com/free/dbip-city-lite-$month.mmdb.gz" && break; \
    done && gunzip /geo.mmdb.gz

# 3. Image finale : seulement le nécessaire, sans les outils de build, et pas en root.
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist dist
COPY server/index.ts server/
COPY --from=geo /geo.mmdb data/dbip-city-lite.mmdb
USER node
EXPOSE 3000
CMD ["node", "server/index.ts"]
