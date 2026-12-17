// Génère server/cities.json pour la simulation : [lat, lon, code pays, population] de ~7300 villes.
// Source : Natural Earth « populated places » (domaine public). À relancer seulement pour mettre à jour.
import { writeFileSync } from 'node:fs';

const SOURCE =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places_simple.geojson';

type Place = {
  latitude: number;
  longitude: number;
  iso_a2: string;
  pop_max: number;
};
const geo: { features: { properties: Place }[] } = await (
  await fetch(SOURCE)
).json();
const cities = geo.features
  .map((f) => f.properties)
  .filter((p) => /^[A-Z]{2}$/.test(p.iso_a2) && p.pop_max > 0) // écarte les territoires sans code ISO
  .map((p) => [
    Math.round(p.latitude * 100) / 100,
    Math.round(p.longitude * 100) / 100,
    p.iso_a2,
    p.pop_max,
  ]);

writeFileSync(
  new URL('./cities.json', import.meta.url),
  JSON.stringify(cities),
);
console.log(`${cities.length} villes écrites dans server/cities.json`);
