import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import maxmind, { type CityResponse } from 'maxmind';

type Position = { lat: number; lon: number; country: string }; // country : code ISO, ex. « FR »
// Format compact envoyé aux navigateurs (5000 lumières dans l'état initial) : [id, lat, lon, teinte, pays].
type Light = [number, number, number, number, string];

const PORT = Number(process.env.PORT ?? 3000);
const SIMULATE = process.argv.includes('--simulate');
// Derrière un proxy (hébergeur, Caddy, Cloudflare…), l'IP du visiteur est la dernière entrée de X-Forwarded-For.
// À ne pas activer sans proxy : n'importe qui pourrait choisir sa position, donc son équipe.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const GEOIP_DB = process.env.GEOIP_DB ?? 'data/dbip-city-lite.mmdb';
const MAX_CLIENTS = 20_000; // au-delà, les nouveaux visiteurs sont refusés plutôt que de faire tomber le serveur
const MAX_PER_IP = 10; // connexions simultanées par IP (un foyer, une école ou un réseau mobile partagent une IP)
const MAX_NEW_PER_IP = 30; // nouvelles connexions par minute et par IP
const FLUSH_MS = 200; // les événements partent par lots : un message par client et par lot
const HEARTBEAT_MS = 25_000; // message vide régulier : les proxys ne coupent pas une connexion silencieuse
const MAX_BUFFER = 1_000_000; // octets en attente pour un client trop lent avant de le couper
const SIM_ONLINE = 5000; // visiteurs simulés en même temps
const SIM_STAY_MS = 70_000; // durée moyenne de connexion simulée

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000', // ignoré par les navigateurs tant que le site est en HTTP
};

const clients = new Set<ServerResponse>();
const online = new Map<number, Light>();
const openPerIp = new Map<string, number>();
const newPerIp = new Map<string, number>(); // remis à zéro chaque minute
let nextId = 1;
let batch = { c: [] as Light[], d: [] as number[] }; // connexions, déconnexions
let snapshot: string | undefined; // état initial, mis en cache entre deux lots

// ~10 km de précision par défaut : on ne diffuse pas la position exacte des visiteurs.
const round = (n: number, factor = 10) => Math.round(n * factor) / factor;
const sse = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

// Géolocalisation locale (DB-IP Lite, CC BY 4.0) : aucune IP ne sort du serveur.
const geo = existsSync(GEOIP_DB)
  ? await maxmind.open<CityResponse>(GEOIP_DB)
  : null;
if (!geo)
  console.warn(
    `Base de géolocalisation absente (${GEOIP_DB}) : les visiteurs ne seront pas localisés.`,
  );

function locate(ip: string): Position | null {
  if (!geo || !maxmind.validate(ip)) return null;
  const { location, country } = geo.get(ip) ?? {};
  if (!location || !country || !/^[A-Z]{2}$/.test(country.iso_code))
    return null;
  return {
    lat: round(location.latitude),
    lon: round(location.longitude),
    country: country.iso_code,
  };
}

function clientIp(req: IncomingMessage) {
  const forwarded = TRUST_PROXY
    ? String(req.headers['x-forwarded-for'] ?? '')
        .split(',')
        .pop()!
        .trim()
    : '';
  return (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, ''); // IPv4 vue en IPv6
}

// Tout dist/ est chargé en mémoire au démarrage (~1 Mo), compressé une fois.
// Seuls ces fichiers existent pour le serveur : aucun chemin demandé n'atteint le disque.
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
const assets = new Map<string, { type: string; body: Buffer; gzip?: Buffer }>();
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
if (existsSync(DIST)) {
  for (const name of readdirSync(DIST, { recursive: true, encoding: 'utf8' })) {
    const file = join(DIST, name);
    if (!statSync(file).isFile()) continue;
    const body = readFileSync(file);
    const type = TYPES[extname(name)] ?? 'application/octet-stream';
    const gzip = /text|json|svg/.test(type)
      ? gzipSync(body, { level: 9 })
      : undefined;
    assets.set('/' + name.split(sep).join('/'), { type, body, gzip });
  }
}

function serveFile(req: IncomingMessage, res: ServerResponse, path: string) {
  const asset = assets.get(path === '/' ? '/index.html' : path);
  if (!asset) return res.writeHead(404).end();
  const gzip =
    asset.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  const body = gzip ? asset.gzip! : asset.body;
  res.writeHead(200, {
    'Content-Type': asset.type,
    'Content-Length': body.length,
    // Les fichiers de /assets/ ont un nom qui change à chaque build : cache illimité.
    'Cache-Control': path.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
    Vary: 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function send(res: ServerResponse, message: string) {
  if (res.writableLength > MAX_BUFFER)
    res.destroy(); // client qui ne suit plus : on le coupe plutôt que saturer la mémoire
  else res.write(message);
}

// Un abonné IPv6 reçoit tout un /64 : les limites s'appliquent au préfixe, sinon il les contourne en changeant d'adresse.
function limitKey(ip: string) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip
    .split('::')
    .map((part) => (part ? part.split(':') : []));
  const groups = tail
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head;
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16))
    .join(':');
}
console.assert(
  limitKey('2001:DB8::1') === limitKey('2001:db8:0:0:abcd::2'),
  'limitKey',
);

function openStream(req: IncomingMessage, res: ServerResponse) {
  const ip = clientIp(req);
  const key = limitKey(ip);
  const open = openPerIp.get(key) ?? 0;
  const recent = newPerIp.get(key) ?? 0;
  if (
    clients.size >= MAX_CLIENTS ||
    open >= MAX_PER_IP ||
    recent >= MAX_NEW_PER_IP
  ) {
    return res.writeHead(429, { 'Retry-After': '60' }).end();
  }
  openPerIp.set(key, open + 1);
  newPerIp.set(key, recent + 1);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
  });
  // L'état initial vient d'avant le lot en cours : le client reçoit ensuite ce lot, rien n'est perdu.
  if (!snapshot) {
    const pending = new Set(batch.c);
    snapshot = sse(
      'snapshot',
      [...online.values()].filter((l) => !pending.has(l)),
    );
  }
  res.write(snapshot);
  clients.add(res);

  // En simulation, une IP non localisable (locale) reçoit une ville au hasard pour tester « ma lumière ».
  const pos = locate(ip) ?? (SIMULATE ? randomCity() : null);
  const id = pos ? connect(pos) : undefined;
  if (id !== undefined) res.write(sse('you', id));

  req.on('close', () => {
    clients.delete(res);
    const left = openPerIp.get(key)! - 1;
    if (left) openPerIp.set(key, left);
    else openPerIp.delete(key);
    if (id !== undefined) disconnect(id);
  });
}

function connect({ lat, lon, country }: Position) {
  const light: Light = [
    nextId++,
    lat,
    lon,
    Math.floor(Math.random() * 360),
    country,
  ];
  online.set(light[0], light);
  batch.c.push(light);
  return light[0];
}

function disconnect(id: number) {
  if (online.delete(id)) batch.d.push(id);
}

setInterval(() => {
  if (!batch.c.length && !batch.d.length) return;
  const message = sse('batch', batch);
  for (const res of clients) send(res, message);
  batch = { c: [], d: [] };
  snapshot = undefined;
}, FLUSH_MS);
setInterval(() => clients.forEach((res) => send(res, ':\n\n')), HEARTBEAT_MS);
setInterval(() => newPerIp.clear(), 60_000);

createServer((req, res) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS))
    res.setHeader(name, value);
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/events' && req.method === 'GET')
    openStream(req, res); // un HEAD ouvrirait un flux pour rien
  else serveFile(req, res, path);
}).listen(PORT, () =>
  console.log(
    `OnlineLightMap sur http://localhost:${PORT} (${assets.size} fichiers servis)`,
  ),
);

process.on('SIGTERM', () => process.exit(0)); // arrêt immédiat demandé par Docker ; les navigateurs se reconnectent seuls

// --- Simulation (développement) ---
// ~7300 villes [lat, lon, code pays, population], générées par build-cities.ts.
type City = [number, number, string, number];
const cities: City[] = SIMULATE
  ? JSON.parse(readFileSync(new URL('./cities.json', import.meta.url), 'utf8'))
  : [];
const UNIFORM_SHARE = 0.25; // part des visiteurs tirés sans tenir compte de la taille de la ville
let totalWeight = 0;
// Poids population^0.8 : les grandes villes dominent sans écraser les petites.
const cumulative = cities.map((c) => (totalWeight += c[3] ** 0.8));
const gauss = () =>
  Math.sqrt(-2 * Math.log(1 - Math.random())) *
  Math.cos(2 * Math.PI * Math.random());

// Premier indice dont le cumul dépasse r (recherche dichotomique).
function bisect(r: number) {
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] > r) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function randomCity(): Position {
  const i =
    Math.random() < UNIFORM_SHARE
      ? Math.floor(Math.random() * cities.length)
      : bisect(Math.random() * totalWeight);
  const [lat, lon, country, pop] = cities[i];
  const spread = 0.03 + Math.sqrt(pop) / 20000; // en degrés : une agglomération s'étale avec sa taille (~0,3° pour Tokyo)
  const lonSpread = spread / Math.max(0.3, Math.cos((lat * Math.PI) / 180)); // un degré de longitude rétrécit vers les pôles
  return {
    lat: round(lat + gauss() * spread, 100),
    lon: round(lon + gauss() * lonSpread, 100),
    country,
  };
}

if (SIMULATE) {
  const visit = (stay: number) => {
    const id = connect(randomCity());
    setTimeout(() => disconnect(id), stay);
  };
  // Démarre déjà plein, puis renouvelle les visiteurs au même rythme qu'ils partent.
  for (let i = 0; i < SIM_ONLINE; i++) visit(Math.random() * 2 * SIM_STAY_MS);
  const perTick = (SIM_ONLINE / SIM_STAY_MS) * 100;
  setInterval(() => {
    for (let i = 0; i < perTick; i++) visit(Math.random() * 2 * SIM_STAY_MS);
  }, 100);
  console.log(`Simulation : ~${SIM_ONLINE} visiteurs en même temps`);
}
