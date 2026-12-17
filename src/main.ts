import './style.css';
import { geoMercator, geoPath } from 'd3-geo';
import { mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import worldUrl from 'world-atlas/countries-110m.json?url';
import detailedUrl from 'world-atlas/countries-50m.json?url';

// Format reçu du serveur : [id, lat, lon, teinte, code pays].
type Wire = [number, number, number, number, string];
// mx, my : position Mercator brute, calculée une fois ; à l'écran = translate + scale × (mx, my).
type Light = {
  id: number;
  country: string;
  hue: number;
  mx: number;
  my: number;
  sprite: HTMLCanvasElement;
  on: number;
  off?: number;
};
type World = Topology<{ countries: GeometryCollection<{}> }>;

const FLASH_MS = 2000;
const FADE_MS = 60_000; // durée d'extinction après déconnexion
const MAX_ZOOM = 40;
const DETAIL_ZOOM = 4; // au-delà, contours détaillés
const MAX_LOG = 50;

const canvas = document.querySelector<HTMLCanvasElement>('#map');
if (!canvas) throw new Error('Élément #map introuvable');
const ctx = canvas.getContext('2d')!;
const background = document.createElement('canvas');
const projection = geoMercator();
const lights = new Map<number, Light>();
let myId: number | undefined;

// Compteurs tenus à jour au fil des événements, affichés au plus une fois par image.
let onlineCount = 0;
const teams = new Map<string, number>();
let countsDirty = true;
const pendingLog: Light[] = [];

const countEl = document.querySelector<HTMLElement>('#count')!;
const meEl = document.querySelector<HTMLElement>('#me')!;
const logEl = document.querySelector<HTMLOListElement>('#log ol')!;
const findMeButton = document.querySelector<HTMLButtonElement>('#find-me')!;
const regionNames = new Intl.DisplayNames(['fr'], { type: 'region' });
function countryName(code: string) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return 'Quelque part'; // code absent ou invalide : of() lève une erreur
  }
}

// Un halo précalculé par tranche de 10° de teinte : copier une image coûte bien moins que créer un dégradé.
const SPRITE = 64;
const sprites = Array.from({ length: 36 }, (_, i) => {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = SPRITE;
  const g = sprite.getContext('2d')!;
  const r = SPRITE / 2;
  const glow = g.createRadialGradient(r, r, 0, r, r, r);
  glow.addColorStop(0, `hsla(${i * 10}, 100%, 85%, 1)`);
  glow.addColorStop(0.3, `hsla(${i * 10}, 100%, 55%, 0.6)`);
  glow.addColorStop(1, `hsla(${i * 10}, 100%, 50%, 0)`);
  g.fillStyle = glow;
  g.fillRect(0, 0, SPRITE, SPRITE);
  return sprite;
});

const loadBorders = async (url: string) => {
  const world: World = await (await fetch(url)).json();
  return mesh(world, world.objects.countries);
};
const borders = await loadBorders(worldUrl);
let detailed: typeof borders | undefined;
let detailedLoading = false;

let zoom = 1;
let dirty = true; // contours à redessiner (la vue a changé)

// Le monde se répète à l'horizontale (on peut tourner sans fin) ; à la verticale, il reste collé aux bords.
function setView(scale: number, tx: number, ty: number) {
  const size = 2 * Math.PI * scale; // Mercator : un carré de cette taille en pixels
  const y =
    size < canvas!.height
      ? canvas!.height / 2
      : Math.min(size / 2, Math.max(canvas!.height - size / 2, ty));
  projection.scale(scale).translate([((tx % size) + size) % size, y]);
  dirty = true;
  if (zoom >= DETAIL_ZOOM && !detailedLoading) {
    detailedLoading = true; // chargé une seule fois, à la première fois qu'on zoome fort
    loadBorders(detailedUrl).then((d) => ((detailed = d), (dirty = true)));
  }
}

// Abscisse de la première copie (à gauche de l'écran) d'un objet centré en x, de demi-largeur r.
const firstCopy = (x: number, r: number, period: number) =>
  x - period * Math.ceil((x + r) / period);

const baseScale = () => canvas!.width / (2 * Math.PI); // zoom 1 : le monde fait la largeur de l'écran

function resetView() {
  zoom = 1;
  setView(baseScale(), canvas!.width / 2, canvas!.height / 2);
}

function resize() {
  canvas!.width = background.width = innerWidth * devicePixelRatio;
  canvas!.height = background.height = innerHeight * devicePixelRatio;
  projection.clipExtent([
    [0, 0],
    [canvas!.width, canvas!.height],
  ]); // ne trace que ce qui est visible
  resetView();
}

// Zoome vers `next` en gardant fixe le point (x, y) de l'écran, en pixels CSS.
function zoomAt(x: number, y: number, next: number) {
  next = Math.min(MAX_ZOOM, Math.max(1, next));
  const ratio = next / zoom;
  const [tx, ty] = projection.translate();
  const px = x * devicePixelRatio;
  const py = y * devicePixelRatio;
  zoom = next;
  setView(baseScale() * zoom, px - (px - tx) * ratio, py - (py - ty) * ratio);
}

function centerOn(light: Light, next: number) {
  zoom = next;
  const scale = baseScale() * zoom;
  setView(
    scale,
    canvas!.width / 2 - scale * light.mx,
    canvas!.height / 2 - scale * light.my,
  );
}

// Les contours ne bougent qu'avec la vue : on ne les redessine pas à chaque image.
function drawBackground() {
  const dpr = devicePixelRatio;
  const bg = background.getContext('2d')!;
  bg.fillStyle = '#04060b';
  bg.fillRect(0, 0, background.width, background.height);
  const path = geoPath(projection);
  const shapes = zoom >= DETAIL_ZOOM && detailed ? detailed : borders;
  const [tx, ty] = projection.translate();
  const period = 2 * Math.PI * projection.scale();
  let d = '';
  for (
    let cx = firstCopy(tx, period / 2, period) + period;
    cx - period / 2 <= background.width;
    cx += period
  ) {
    projection.translate([cx, ty]);
    d += path(shapes) ?? '';
  }
  projection.translate([tx, ty]);
  // Lueur imitée par un trait large et transparent sous le trait fin (bien plus rapide que shadowBlur).
  const lines = new Path2D(d);
  bg.strokeStyle = 'rgba(42, 176, 224, 0.18)';
  bg.lineWidth = 5 * dpr;
  bg.stroke(lines);
  bg.strokeStyle = '#1f6a87';
  bg.lineWidth = dpr;
  bg.stroke(lines);
}

function drawLights(now: number) {
  ctx.globalCompositeOperation = 'lighter'; // les halos s'additionnent comme des LED
  const dpr = devicePixelRatio;
  const size = Math.sqrt(zoom); // les points grossissent avec le zoom, moins vite que la carte
  const [tx, ty] = projection.translate();
  const scale = projection.scale();
  const period = 2 * Math.PI * scale;
  const { width, height } = canvas!;
  for (const light of lights.values()) {
    const fade = light.off === undefined ? 1 : 1 - (now - light.off) / FADE_MS;
    if (fade <= 0) {
      lights.delete(light.id);
      continue;
    }
    const y = ty + scale * light.my;
    const k = Math.max(0, 1 - (now - light.on) / FLASH_MS); // 1 à l'arrivée, 0 après le flash
    const r = (4 * size + 25 * k) * dpr;
    if (y + r < 0 || y - r > height) continue;
    ctx.globalAlpha = (0.5 + 0.5 * k) * fade;
    for (
      let x = firstCopy(tx + scale * light.mx, r, period) + period;
      x - r <= width;
      x += period
    ) {
      ctx.drawImage(light.sprite, x - r, y - r, 2 * r, 2 * r);
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  const me = myId === undefined ? undefined : lights.get(myId);
  if (me) {
    // Anneau qui pulse autour de sa propre lumière.
    const r = (8 + 4 * size) * dpr;
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.5 + 0.3 * Math.sin(now / 300)})`;
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    for (
      let x = firstCopy(tx + scale * me.mx, r, period) + period;
      x - r <= width;
      x += period
    ) {
      ctx.moveTo(x + r, ty + scale * me.my);
      ctx.arc(x, ty + scale * me.my, r, 0, 2 * Math.PI);
    }
    ctx.stroke();
  }
}

function updatePanels() {
  if (countsDirty) {
    countsDirty = false;
    countEl.textContent = `${onlineCount} connecté${onlineCount > 1 ? 's' : ''}`;
    const me = myId === undefined ? undefined : lights.get(myId);
    if (me) {
      const team = teams.get(me.country) ?? 0;
      meEl.textContent = `Tu es en ${countryName(me.country)} : ${team} joueur${team > 1 ? 's' : ''} dans ton équipe.`;
    }
  }
  if (pendingLog.length) {
    const time = new Date().toLocaleTimeString('fr-FR');
    const items = pendingLog
      .splice(0)
      .slice(-MAX_LOG)
      .map((light) => {
        const item = document.createElement('li');
        const dot = document.createElement('span');
        dot.className = 'dot';
        dot.style.color = `hsl(${light.hue}, 100%, 60%)`;
        item.append(dot, `${time} · ${countryName(light.country)}`); // texte brut : rien n'est interprété comme du HTML
        return item;
      });
    logEl.prepend(...items.reverse()); // le plus récent en haut
    while (logEl.children.length > MAX_LOG) logEl.lastElementChild!.remove();
  }
}

function frame(now: number) {
  if (dirty) {
    drawBackground();
    dirty = false;
  }
  ctx.drawImage(background, 0, 0);
  drawLights(now);
  updatePanels();
  requestAnimationFrame(frame);
}

function addLight([id, lat, lon, hue, country]: Wire, on: number) {
  const light: Light = {
    id,
    country,
    hue,
    mx: (lon * Math.PI) / 180,
    my: -Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)), // y vers le bas, comme d3.geoMercator
    sprite: sprites[Math.round(hue / 10) % 36],
    on,
  };
  lights.set(id, light);
  onlineCount++;
  teams.set(country, (teams.get(country) ?? 0) + 1);
  countsDirty = true;
  return light;
}

const events = new EventSource('/events');
// Reçu à chaque (re)connexion : les visiteurs déjà en ligne, sans flash.
events.addEventListener('snapshot', (e) => {
  lights.clear();
  teams.clear();
  onlineCount = 0;
  for (const wire of JSON.parse(e.data) as Wire[]) addLight(wire, -Infinity);
});
events.addEventListener('batch', (e) => {
  const { c, d }: { c: Wire[]; d: number[] } = JSON.parse(e.data);
  const now = performance.now();
  for (const wire of c) pendingLog.push(addLight(wire, now));
  // Onglet en arrière-plan : plus d'images dessinées, donc on fait le ménage ici pour ne pas accumuler.
  if (pendingLog.length > MAX_LOG)
    pendingLog.splice(0, pendingLog.length - MAX_LOG);
  if (document.hidden) {
    for (const light of lights.values())
      if (light.off !== undefined && now - light.off > FADE_MS)
        lights.delete(light.id);
  }
  for (const id of d) {
    const light = lights.get(id);
    if (!light || light.off !== undefined) continue;
    light.off = now;
    onlineCount--;
    teams.set(light.country, teams.get(light.country)! - 1);
    countsDirty = true;
  }
});
// Le navigateur se reconnecte seul après une coupure ; CLOSED veut dire refusé (serveur plein ou trop de connexions).
events.onerror = () => {
  if (events.readyState === EventSource.CLOSED)
    countEl.textContent = 'Connexion refusée, réessaie plus tard';
};
events.addEventListener('you', (e) => {
  myId = JSON.parse(e.data);
  findMeButton.disabled = false;
  countsDirty = true;
});

// Zoom à la molette, centré sur le curseur.
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, zoom * Math.exp(-e.deltaY * 0.002));
  },
  { passive: false },
);

// Glisser à un doigt (ou souris) : déplacement. Deux doigts : pincer pour zoomer.
const pointers = new Map<number, [number, number]>();
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
});
canvas.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const cur: [number, number] = [e.clientX, e.clientY];
  pointers.set(e.pointerId, cur);
  if (pointers.size === 1) {
    const [tx, ty] = projection.translate();
    const dpr = devicePixelRatio;
    setView(
      projection.scale(),
      tx + (cur[0] - prev[0]) * dpr,
      ty + (cur[1] - prev[1]) * dpr,
    );
  } else if (pointers.size === 2) {
    // Un seul doigt bouge à chaque événement : on zoome autour de l'autre, qui reste fixe.
    const [ox, oy] = [...pointers.entries()].find(
      ([id]) => id !== e.pointerId,
    )![1];
    const ratio =
      Math.hypot(cur[0] - ox, cur[1] - oy) /
      Math.hypot(prev[0] - ox, prev[1] - oy);
    if (Number.isFinite(ratio) && ratio > 0) zoomAt(ox, oy, zoom * ratio);
  }
});
const release = (e: PointerEvent) => pointers.delete(e.pointerId);
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

// Menu
document.querySelector('#reset-view')!.addEventListener('click', resetView);
findMeButton.addEventListener('click', () => {
  const me = myId === undefined ? undefined : lights.get(myId);
  if (me) centerOn(me, 6);
});
document
  .querySelector<HTMLInputElement>('#show-log')!
  .addEventListener('change', (e) => {
    document.querySelector<HTMLElement>('#log')!.hidden = !(
      e.target as HTMLInputElement
    ).checked;
  });

addEventListener('resize', resize);
resize();
requestAnimationFrame(frame);
