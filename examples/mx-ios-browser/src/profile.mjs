/**
 * Profile store. One profile = one stable "iPhone in Mexico" identity:
 * device model, Safari version, seed (canvas/audio noise), city/timezone,
 * geolocation, proxy. Kept stable across launches on purpose — a device whose
 * fingerprint changes every session looks far more suspicious than one that
 * never changes.
 */
import { createRequire } from 'node:module';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MX = JSON.parse(readFileSync(join(ROOT, 'config', 'mexico.json'), 'utf8'));
export const PROFILES_DIR = resolve(process.env.MXIOS_PROFILES_DIR || join(ROOT, 'profiles'));

const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const pick = (arr) => arr[randomInt(arr.length)];
const weighted = (arr) => {
  const total = arr.reduce((s, x) => s + x.weight, 0);
  let n = randomInt(total);
  for (const x of arr) { if ((n -= x.weight) < 0) return x; }
  return arr[0];
};

export function assertName(name) {
  if (!NAME_RE.test(name || '')) throw new Error(`Invalid profile name "${name}" (use a-z, 0-9, _ or -, max 64).`);
  return name;
}

export const profileDir = (name) => join(PROFILES_DIR, assertName(name));
const profileFile = (name) => join(profileDir(name), 'profile.json');

/** "http://user:pass@host:port" -> Playwright proxy object. */
export function parseProxy(str) {
  if (!str) return null;
  const u = new URL(/^[a-z0-9]+:\/\//i.test(str) ? str : `http://${str}`);
  if (!['http:', 'https:', 'socks5:'].includes(u.protocol)) throw new Error(`Unsupported proxy scheme ${u.protocol}`);
  const p = { server: `${u.protocol}//${u.hostname}:${u.port || (u.protocol === 'socks5:' ? 1080 : 80)}` };
  if (u.username) p.username = decodeURIComponent(u.username);
  if (u.password) p.password = decodeURIComponent(u.password);
  return p;
}

export function iosUserAgent(safariVersion) {
  return `Mozilla/5.0 (iPhone; CPU iPhone OS ${MX.iosUaOsToken} like Mac OS X) AppleWebKit/605.1.15 ` +
    `(KHTML, like Gecko) Version/${safariVersion} Mobile/15E148 Safari/604.1`;
}

/** Small stable offset so profiles in one city don't share exact coordinates. */
function jitter(lat, lon) {
  const d = () => (randomInt(-2000, 2001) / 100000); // about +-2 km
  return { latitude: +(lat + d()).toFixed(6), longitude: +(lon + d()).toFixed(6), accuracy: 20 + randomInt(60) };
}

export function createProfile(name, opts = {}) {
  assertName(name);
  if (existsSync(profileFile(name))) throw new Error(`Profile "${name}" already exists.`);
  const { devices } = require('playwright');
  const device = opts.device || pick(MX.devices);
  if (!devices[device]) throw new Error(`Unknown device "${device}". Try one of: ${MX.devices.join(', ')}`);
  const city = opts.city ? MX.cities.find((c) => c.id === opts.city) : weighted(MX.cities);
  if (!city) throw new Error(`Unknown city "${opts.city}". Options: ${MX.cities.map((c) => c.id).join(', ')}`);
  const safariVersion = pick(MX.safariVersions);
  const profile = {
    name,
    createdAt: new Date().toISOString(),
    device,
    safariVersion,
    userAgent: iosUserAgent(safariVersion),
    seed: randomInt(1, 2 ** 31),
    locale: MX.locale,
    languages: MX.languages,
    acceptLanguage: MX.acceptLanguage,
    hardwareConcurrency: MX.hardwareConcurrency,
    webgl: MX.webgl,
    city: city.name,
    timezoneId: city.tz,
    geolocation: jitter(city.lat, city.lon),
    proxy: opts.proxy || null,
    webrtc: 'relay',
    patchWorkers: 'blob',
  };
  saveProfile(profile);
  return profile;
}

export function saveProfile(profile) {
  mkdirSync(profileDir(profile.name), { recursive: true });
  writeFileSync(profileFile(profile.name), JSON.stringify(profile, null, 2));
}

export function loadProfile(name) {
  const f = profileFile(name);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

export function listProfiles() {
  if (!existsSync(PROFILES_DIR)) return [];
  return readdirSync(PROFILES_DIR).filter((n) => NAME_RE.test(n)).map(loadProfile).filter(Boolean);
}

/** Align timezone + geolocation with where the proxy IP actually is. */
export function applyIpGeo(profile, ipInfo) {
  const changed = profile.timezoneId !== ipInfo.timezone || profile.city !== ipInfo.city;
  if (!changed) return false;
  profile.city = ipInfo.city;
  profile.timezoneId = ipInfo.timezone;
  profile.geolocation = jitter(ipInfo.lat, ipInfo.lon);
  profile.ipGeoSyncedAt = new Date().toISOString();
  return true;
}
