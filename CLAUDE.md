# worldmapsite

Site web : une carte du monde très sombre (style néon, seulement les contours des pays). Chaque connexion allume une lumière de couleur, comme une LED, à l'endroit du visiteur : un flash, puis un point qui reste tant que la personne est connectée et s'éteint en une minute après son départ. Le nom du site est OnlineLightMap. Gamification prévue : les joueurs d'un même pays forment une équipe contre les autres pays ; l'équipe est identifiée par le code pays ISO. Les règles du jeu ne sont pas encore définies : demander à l'utilisateur avant de décider.

## Technologies

- Vite + TypeScript (mode strict), sans framework
- Prettier pour le formatage
- Développement sous Windows, dans VS Code

## Commandes

Node n'est pas installé sur la machine : tout passe par Docker. `docker compose up` lance le site avec la simulation. Pour une commande, utiliser `docker compose run --rm web <commande>`.

- `npm install` : installer les dépendances
- `npm run dev` : serveur de développement sur http://localhost:5173
- `npm run server` / `npm run server:sim` : serveur des connexions (SSE) sur le port 3000, avec ou sans connexions simulées
- `docker build -t onlinelightmap .` : image de production (voir la section « Mise en ligne » du README)
- `npm run typecheck` : vérifier les types
- `npm run build` : vérifier les types et générer `dist/`
- `npm run format` : formater le code

## Structure

- `index.html` : page d'entrée
- `src/main.ts` : carte (canvas + d3-geo) et lumières, reçues du serveur via `EventSource('/events')`
- `server/index.ts` : serveur Node sans framework. En production, il sert aussi `dist/` avec des en-têtes de sécurité. Il géolocalise sur place avec DB-IP Lite (pas de service externe), diffuse en SSE par lots, limite les connexions par IP et contient la simulation.
- `Dockerfile` : image de production (build, base DB-IP, exécution hors root)
- `server/cities.json` : villes utilisées par la simulation, générées par `server/build-cities.ts` (Natural Earth, domaine public)
- `src/style.css` : styles globaux
- `public/` : fichiers servis tels quels (images, données)

## Règles

- Répondre en français.
- Lancer `npm run build` avant de déclarer une tâche terminée.
- Sécurité : ne lire X-Forwarded-For que si `TRUST_PROXY=1`, sinon un joueur peut choisir sa position, donc son équipe. Insérer tout texte venant du réseau avec `textContent`, jamais avec `innerHTML`.
- Ne jamais committer de clé d'API : les mettre dans `.env.local`, ignoré par git. Toute variable `VITE_*` est visible dans le navigateur.

## Skills

- Pour toute tâche de code, utiliser le skill `ponytail` (niveau `full`) : la plus petite solution qui répond entièrement au besoin.
- Les rapports de `ponytail-review` et `ponytail-audit` sont à rédiger en français simple.
- Source : https://github.com/DietrichGebert/ponytail, version 5.4.0, commit c018488, licence MIT. Skills copiés à la main, donc pas de mise à jour automatique.
