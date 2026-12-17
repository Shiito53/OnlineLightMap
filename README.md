# OnlineLightMap

Une carte du monde sombre où chaque visiteur connecté allume une lumière à l'endroit où il se trouve.

## Développement

Il suffit de Docker Desktop : Node et les dépendances restent dans le conteneur.

```
docker compose up
```

Le site est disponible sur http://localhost:5173, avec environ 5000 connexions simulées. Dans VS Code, F5 lance aussi le conteneur et le navigateur. Les autres commandes passent par le conteneur, par exemple `docker compose run --rm web npm run build`.

- `npm run build` : vérifie les types et génère `dist/`
- `npm run format` : formate le code
- `npm run cities` : régénère `server/cities.json`, les villes utilisées par la simulation

## Mise en ligne

L'image Docker contient tout : le site, le serveur des connexions et la base de géolocalisation.

```
docker build -t onlinelightmap .
docker run -d --restart unless-stopped -p 3000:3000 -e TRUST_PROXY=1 onlinelightmap
```

- **HTTPS** : le serveur parle en HTTP sur le port 3000. Il faut le mettre derrière quelque chose qui fournit le HTTPS : l'hébergeur, Caddy ou Cloudflare.
- **`TRUST_PROXY=1`** : à mettre seulement s'il y a bien un proxy devant le serveur, sinon les visiteurs pourraient choisir leur position, et donc leur équipe. Sans proxy, ne pas le mettre.
- **Hébergeur** : il faut un hébergeur qui garde des connexions ouvertes longtemps (un VPS, Fly.io, Render, Railway…). Les plateformes « serverless » (Vercel, Netlify) ne conviennent pas.
- **Mémoire** : environ 150 Mo, dont la base de géolocalisation chargée en mémoire. Il faut prévoir au moins 512 Mo.
- **Géolocalisation** : la base DB-IP Lite est téléchargée pendant la construction de l'image. Reconstruire l'image chaque mois la garde à jour. Sa licence (CC BY 4.0) impose la mention « IP Geolocation by DB-IP », affichée en bas de la page.
- **Limites** : 10 connexions simultanées et 30 nouvelles connexions par minute par adresse IP, 20 000 connexions au total. Les valeurs sont en haut de `server/index.ts`.

## Vie privée

Les adresses IP ne sont ni stockées ni envoyées à un service extérieur : la géolocalisation se fait sur le serveur, et seules une position arrondie à environ 10 km et le code pays sont diffusés.
