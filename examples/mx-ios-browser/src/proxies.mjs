/**
 * Proxy list tools: parse the formats Vietnamese/Mexican proxy sellers ship,
 * health-check each proxy through itself (alive, latency, exit IP, city),
 * and bulk-create one profile per live Mexican proxy.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createProfile, listProfiles, parseProxy, applyIpGeo, saveProfile } from './profile.mjs';
import { lookupExitIp } from './geo.mjs';

/**
 * Accepts, one per line ("#" = comment):
 *   host:port                 host:port:user:pass
 *   user:pass@host:port       http://user:pass@host:port   socks5://host:port
 */
export function normalizeProxyLine(line) {
  // Tolerate copy-paste junk: list bullets, markdown links, stray "@" at the end.
  const s = line.trim()
    .replace(/^[*\-•]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/@+$/, '')
    .replace(/`/g, '')
    .trim();
  if (!s || s.startsWith('#')) return null;
  const hostPort = /^[a-z0-9.-]+:\d{1,5}$/i;
  const at = s.indexOf('@');
  if (at > 0 && !/^[a-z0-9]+:\/\//i.test(s)) {
    // Host-first: "host:port@user@pass" or "host:port@user:pass"
    const head = s.slice(0, at);
    const rest = s.slice(at + 1);
    if (hostPort.test(head) && !hostPort.test(s.slice(s.lastIndexOf('@') + 1))) {
      const sep = rest.includes('@') ? rest.indexOf('@') : rest.indexOf(':');
      if (sep <= 0) throw new Error(`Thiếu mật khẩu: ${head}@...`);
      const user = rest.slice(0, sep);
      const pass = rest.slice(sep + 1);
      return parseProxy(`http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${head}`);
    }
  }
  if (/^[a-z0-9]+:\/\//i.test(s) || s.includes('@')) return parseProxy(s);
  const parts = s.split(':');
  if (parts.length === 2) return parseProxy(`http://${parts[0]}:${parts[1]}`);
  if (parts.length >= 4) {
    const [host, port, user, ...pass] = parts;
    return parseProxy(`http://${encodeURIComponent(user)}:${encodeURIComponent(pass.join(':'))}@${host}:${port}`);
  }
  throw new Error(`Không hiểu định dạng proxy: ${s}`);
}

/**
 * Turns a user-typed path into proxies: a file, "proxy" meaning "proxy.txt"
 * (Windows hides extensions), or a folder (every .txt inside). Returns null
 * when the argument is not a path at all.
 */
export function readProxySource(arg) {
  const a = String(arg).trim().replace(/^["']|["']$/g, '');
  const target = [a, `${a}.txt`].find((p) => existsSync(p));
  if (!target) return null;
  if (statSync(target).isDirectory()) {
    const files = readdirSync(target).filter((f) => /\.txt$/i.test(f));
    if (!files.length) throw new Error(`Thư mục ${target} không có file .txt nào chứa proxy.`);
    return files.flatMap((f) => readProxyFile(join(target, f)));
  }
  return readProxyFile(target);
}

export function readProxyFile(file) {
  const out = [];
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    try {
      const p = normalizeProxyLine(line);
      if (p) out.push(p);
    } catch (e) {
      console.warn(`⚠  Dòng ${i + 1}: ${e.message}`);
    }
  });
  return out;
}

export const proxyKey = (p) => `${p.server}|${p.username || ''}`;
export const proxyLabel = (p) => `${p.username ? `${p.username}@` : ''}${p.server.replace(/^[a-z0-9]+:\/\//, '')}`;

/** Runs `fn` over `items` with at most `limit` in flight. */
async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function checkProxy(proxy, timeout = 10000) {
  const t0 = Date.now();
  try {
    const info = await lookupExitIp(proxy, { timeout });
    return { proxy, ok: true, ms: Date.now() - t0, info, isMX: info.countryCode === 'MX' };
  } catch (e) {
    const msg = e.message.split('\n')[0].replace(/^Could not determine exit IP location: /, '').replace(/^apiRequestContext\.get: /, '');
    return { proxy, ok: false, ms: Date.now() - t0, error: msg.slice(0, 70) };
  }
}

export async function checkProxies(proxies, { concurrency = 5, timeout = 10000, onResult } = {}) {
  return pool(proxies, concurrency, async (p) => {
    const r = await checkProxy(p, timeout);
    if (onResult) onResult(r);
    return r;
  });
}

export function formatResult(r, name) {
  const tag = name ? `${name.padEnd(12)} ` : '';
  if (!r.ok) return `💀 ${tag}${proxyLabel(r.proxy).padEnd(34)} CHẾT     ${r.error}`;
  const flag = r.isMX ? '🇲🇽' : '⛔';
  return `${flag} ${tag}${proxyLabel(r.proxy).padEnd(34)} ${String(r.ms).padStart(5)}ms  ${r.info.ip.padEnd(15)} ${r.info.city}, ${r.info.country}`;
}

/** Creates profiles `${prefix}NN` for each live MX proxy not already in use. */
export async function importProxies(proxies, opts) {
  const { prefix = 'acc', allowNonMx = false, device, city } = opts;
  const existing = listProfiles();
  const used = new Set(existing.filter((p) => p.proxy).map((p) => proxyKey(p.proxy)));
  const taken = new Set(existing.map((p) => p.name));
  const fresh = [];
  for (const p of proxies) {
    const k = proxyKey(p);
    if (used.has(k)) { console.log(`↷  Bỏ qua (đã gán cho profile khác): ${proxyLabel(p)}`); continue; }
    used.add(k);
    fresh.push(p);
  }
  if (!fresh.length) return { created: [], skipped: [] };

  console.log(`🔎 Đang kiểm tra ${fresh.length} proxy...`);
  const results = await checkProxies(fresh, { onResult: (r) => console.log(formatResult(r)) });

  const width = Math.max(2, String(taken.size + results.length).length);
  let idx = 1;
  const nextName = () => {
    let n;
    do { n = `${prefix}${String(idx++).padStart(width, '0')}`; } while (taken.has(n));
    taken.add(n);
    return n;
  };

  const created = [];
  const skipped = [];
  for (const r of results) {
    if (!r.ok || (!r.isMX && !allowNonMx)) { skipped.push(r); continue; }
    const profile = createProfile(nextName(), { proxy: r.proxy, device, city });
    if (r.isMX) { applyIpGeo(profile, r.info); saveProfile(profile); }
    created.push({ profile, result: r });
  }
  return { created, skipped };
}
