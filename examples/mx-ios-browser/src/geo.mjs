/**
 * Looks up where the proxy exit IP is, *through the proxy itself*, so the
 * profile's timezone/geolocation can be matched to the IP. A Mexico City
 * timezone on a Vietnamese IP is the #1 giveaway of a spoofed profile.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const PROVIDERS = [
  {
    url: 'http://ip-api.com/json/?fields=status,message,country,countryCode,regionName,city,lat,lon,timezone,query',
    map: (j) => (j.status === 'success'
      ? { ip: j.query, countryCode: j.countryCode, country: j.country, region: j.regionName, city: j.city, lat: j.lat, lon: j.lon, timezone: j.timezone }
      : null),
  },
  {
    url: 'https://ipwho.is/',
    map: (j) => (j.success
      ? { ip: j.ip, countryCode: j.country_code, country: j.country, region: j.region, city: j.city, lat: j.latitude, lon: j.longitude, timezone: j.timezone && j.timezone.id }
      : null),
  },
];

export async function lookupExitIp(proxy, { timeout = 15000 } = {}) {
  const { request } = require('playwright');
  const ctx = await request.newContext({ proxy: proxy || undefined, timeout, ignoreHTTPSErrors: false });
  let lastErr;
  try {
    for (const p of PROVIDERS) {
      try {
        const res = await ctx.get(p.url);
        if (!res.ok()) { lastErr = new Error(`${p.url} -> HTTP ${res.status()}`); continue; }
        const info = p.map(await res.json());
        if (info && info.timezone) return info;
      } catch (e) { lastErr = e; }
    }
  } finally {
    await ctx.dispose();
  }
  throw new Error(`Could not determine exit IP location: ${lastErr ? lastErr.message : 'no provider answered'}`);
}
