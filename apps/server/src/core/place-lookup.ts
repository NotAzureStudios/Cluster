import { createRequire } from "node:module";
import { normalizeSearchText } from "@cluster/shared";

// Turns coordinates into a town, region and country without asking anyone: the
// GeoNames city list ships with Cluster, so a picture's location never leaves
// the server.

type Places = { latitude: Float32Array; longitude: Float32Array; rows: Array<[name: string, country: string, admin1: string, admin2: string]>; admin1: Map<string, string>; admin2: Map<string, string> };
export type PlaceMatch = { place: string; placeSearch: string };

const MAX_DISTANCE_KM = 120;
const IDLE_MS = 5 * 60_000;
const load = createRequire(import.meta.url);
let places: Places | null = null;
let idle: NodeJS.Timeout | null = null;

function readJson(id: string) {
  const value = load(id);
  // The parsed file is much larger than what's kept from it.
  delete load.cache[load.resolve(id)];
  return value;
}

function loadPlaces(): Places {
  if (!places) {
    const cities: any[] = readJson("cities.json");
    const names = (rows: any[]) => new Map<string, string>(rows.map((row) => [row.code, row.name]));
    places = {
      latitude: Float32Array.from(cities, (city) => Number(city.lat)),
      longitude: Float32Array.from(cities, (city) => Number(city.lng)),
      rows: cities.map((city) => [city.name, city.country, city.admin1, city.admin2]),
      admin1: names(readJson("cities.json/admin1.json")),
      admin2: names(readJson("cities.json/admin2.json")),
    };
  }
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => { places = null; }, IDLE_MS);
  idle.unref();
  return places;
}

const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
function countryName(code: string) { try { return countryNames.of(code) || code; } catch { return code; } }

export function lookUpPlace(latitude: number, longitude: number): PlaceMatch | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const data = loadPlaces();
  const shrink = Math.cos(latitude * Math.PI / 180);
  let best = -1;
  let bestDistance = (MAX_DISTANCE_KM / 111.2) ** 2;
  for (let index = 0; index < data.rows.length; index += 1) {
    const north = data.latitude[index] - latitude;
    let east = Math.abs(data.longitude[index] - longitude);
    if (east > 180) east = 360 - east;
    east *= shrink;
    const distance = north * north + east * east;
    if (distance < bestDistance) { best = index; bestDistance = distance; }
  }
  if (best < 0) return null;
  const [name, country, admin1, admin2] = data.rows[best];
  const region = data.admin1.get(`${country}.${admin1}`) || "";
  const district = data.admin2.get(`${country}.${admin1}.${admin2}`) || "";
  const parts = [name, region, countryName(country)].filter((part, index, all) => part && all.indexOf(part) === index);
  // The leading space lets a search match the start of any word. The district
  // isn't shown but is searchable: it's how a photo in Hollywood is found by "los angeles".
  return { place: parts.join(", "), placeSearch: ` ${normalizeSearchText([...parts, district, country === "US" ? "usa" : "", country === "GB" ? "uk" : ""].join(" "))}` };
}
