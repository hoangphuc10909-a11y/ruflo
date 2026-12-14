#!/usr/bin/env node
/**
 * mxios — iPhone/Mexico browser profiles.
 *
 *   node src/cli.mjs create <name> [--proxy URL] [--device "iPhone 15 Pro"] [--city cdmx]
 *   node src/cli.mjs open   <name> [--engine webkit|chromium|brave] [--url URL] [--no-geo-sync] [--allow-non-mx]
 *   node src/cli.mjs audit  <name> [--engine ...]
 *   node src/cli.mjs list
 *   node src/cli.mjs show   <name>
 *   node src/cli.mjs check-proxy [file.txt]     (no file = check every profile's proxy)
 *   node src/cli.mjs import <file.txt> [--prefix acc]
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createProfile, listProfiles, loadProfile, saveProfile, applyIpGeo, MX } from './profile.mjs';
import { checkProxies, formatResult, importProxies, normalizeProxyLine, readProxySource } from './proxies.mjs';
import { launchProfile } from './engine.mjs';
import { lookupExitIp } from './geo.mjs';
import { runAudit } from './audit.mjs';

const HELP = `mxios — trình duyệt giả lập iPhone tại Mexico

  create <tên>  Tạo profile mới (cố định vân tay)
      --proxy URL       http://user:pass@host:port (BẮT BUỘC nên có: proxy IP Mexico)
      --device NAME     ${MX.devices.join(' | ')}
      --city ID         ${MX.cities.map((c) => c.id).join(' | ')}
  open <tên>    Mở trình duyệt (tự tạo profile nếu chưa có)
      --engine E        webkit (mặc định, giống Safari nhất) | chromium | brave
      --url URL         trang mở đầu
      --no-geo-sync     không tự khớp múi giờ/GPS theo IP proxy
      --allow-non-mx    vẫn mở dù IP proxy không ở Mexico
      --workers M       blob (mặc định, an toàn) | all (vá cả worker URL thường,
                        có thể hỏng site có CSP chặt) | off
  audit <tên>   Kiểm tra rò rỉ vân tay (headless)
  list          Liệt kê profile
  show <tên>    Xem chi tiết profile (ẩn mật khẩu proxy)
  check-proxy [file.txt]
                Kiểm tra proxy sống/chết, tốc độ, IP, thành phố.
                Không truyền file = kiểm tra proxy của mọi profile.
  import <file.txt | "proxy1" "proxy2" ...>
                Mỗi proxy Mexico còn sống -> 1 profile mới (acc01, acc02...).
                Bỏ qua proxy chết, proxy ngoài Mexico, proxy đã gán.
      --prefix P        tiền tố tên profile (mặc định: acc)

  Định dạng proxy (mỗi dòng 1 proxy, # là ghi chú):
      host:port   host:port:user:pass   host:port@user@pass   user:pass@host:port
      http://user:pass@host:port   socks5://host:port`;

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    proxy: { type: 'string' }, device: { type: 'string' }, city: { type: 'string' },
    engine: { type: 'string', default: 'webkit' }, url: { type: 'string' },
    'no-geo-sync': { type: 'boolean', default: false }, 'allow-non-mx': { type: 'boolean', default: false },
    workers: { type: 'string' }, prefix: { type: 'string', default: 'acc' }, json: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
  },
});
const [cmd, name] = positionals;

const redact = (p) => ({ ...p, proxy: p.proxy ? { ...p.proxy, password: p.proxy.password ? '***' : undefined } : null });

/** Each arg is a proxy-list file if it exists, otherwise a proxy string. */
function proxiesFromArgs(args) {
  const out = [];
  for (const a of args) {
    const fromPath = readProxySource(a);
    if (fromPath) { out.push(...fromPath); continue; }
    if (/[\\/]/.test(a) && !/^[a-z0-9]+:\/\//i.test(a)) {
      console.warn(`⚠  Không tìm thấy file/thư mục: ${a}`);
      console.warn('   Mẹo: chuột phải file proxy → "Copy as path" rồi dán vào đây.');
      continue;
    }
    try { const p = normalizeProxyLine(a); if (p) out.push(p); } catch (e) { console.warn(`⚠  ${e.message}`); }
  }
  return out;
}

async function syncGeo(profile) {
  if (!profile.proxy) {
    console.warn('⚠  KHÔNG có proxy: trang web sẽ thấy IP thật của bạn (không phải Mexico).');
    console.warn('   Múi giờ/GPS Mexico + IP Việt Nam = mâu thuẫn, dễ bị đánh dấu. Dùng --proxy với IP Mexico.');
    return;
  }
  if (v['no-geo-sync']) return;
  const t0 = Date.now();
  let ip;
  try {
    ip = await lookupExitIp(profile.proxy);
  } catch (e) {
    throw new Error(`Proxy của "${profile.name}" không phản hồi (chết, sai mật khẩu hoặc hết hạn).\n   Đổi proxy: node src/cli.mjs open ${profile.name} --proxy "host:port:user:pass"\n   Chi tiết: ${e.message.split('\n')[0]}`);
  }
  const ms = Date.now() - t0;
  console.log(`🌐 IP proxy: ${ip.ip} — ${ip.city}, ${ip.region}, ${ip.country} (${ip.timezone}) — ${ms}ms`);
  if (ms > 5000) console.warn('⚠  Proxy chậm (>5s), web có thể load lâu.');
  if (ip.countryCode !== 'MX' && !v['allow-non-mx']) {
    throw new Error(`IP proxy đang ở ${ip.country}, không phải Mexico. Đổi proxy hoặc dùng --allow-non-mx.`);
  }
  if (ip.countryCode === 'MX' && applyIpGeo(profile, ip)) {
    saveProfile(profile);
    console.log(`📍 Đã khớp múi giờ/GPS theo IP: ${profile.city} (${profile.timezoneId})`);
  }
}

function getOrCreate(n) {
  let p = loadProfile(n);
  if (!p) {
    p = createProfile(n, { proxy: normalizeProxyLine(v.proxy), device: v.device, city: v.city });
    console.log(`✨ Đã tạo profile "${n}": ${p.device}, Safari ${p.safariVersion}, ${p.city}`);
  } else if (v.proxy) {
    p.proxy = normalizeProxyLine(v.proxy);
  }
  if (v.workers) {
    if (!['blob', 'all', 'off'].includes(v.workers)) throw new Error('--workers phải là blob | all | off');
    p.patchWorkers = v.workers;
  }
  saveProfile(p);
  return p;
}

async function main() {
  if (v.help || !cmd) { console.log(HELP); return; }
  if (cmd === 'list') {
    const all = listProfiles();
    if (!all.length) console.log('(chưa có profile)');
    for (const p of all) console.log(`${p.name.padEnd(20)} ${p.device.padEnd(18)} ${p.city.padEnd(18)} ${p.timezoneId.padEnd(20)} proxy:${p.proxy ? 'có' : 'KHÔNG'}`);
    return;
  }
  if (cmd === 'check-proxy') {
    if (name) {
      const list = proxiesFromArgs(positionals.slice(1));
      console.log(`🔎 Kiểm tra ${list.length} proxy...`);
      const res = await checkProxies(list, { onResult: (r) => console.log(formatResult(r)) });
      const alive = res.filter((r) => r.ok);
      console.log(`\nSống: ${alive.length}/${res.length} — IP Mexico: ${alive.filter((r) => r.isMX).length}`);
    } else {
      const profs = listProfiles().filter((p) => p.proxy);
      if (!profs.length) { console.log('(không có profile nào có proxy)'); return; }
      console.log(`🔎 Kiểm tra proxy của ${profs.length} profile...`);
      const res = await checkProxies(profs.map((p) => p.proxy));
      res.forEach((r, i) => console.log(formatResult(r, profs[i].name)));
      const bad = res.filter((r) => !r.ok || !r.isMX).length;
      console.log(`\n${res.length - bad}/${res.length} profile sẵn sàng${bad ? ` — ${bad} cần đổi proxy` : ''}`);
    }
    return;
  }
  if (cmd === 'import') {
    if (!name) throw new Error('Thiếu proxy. Ví dụ: node src/cli.mjs import proxies.txt  hoặc  import "host:port@user@pass" "..."');
    const { created, skipped } = await importProxies(proxiesFromArgs(positionals.slice(1)), {
      prefix: v.prefix, allowNonMx: v['allow-non-mx'], device: v.device, city: v.city,
    });
    console.log('');
    for (const { profile: p } of created) console.log(`✨ ${p.name.padEnd(10)} ${p.device.padEnd(18)} ${p.city}`);
    console.log(`\nĐã tạo ${created.length} profile, bỏ qua ${skipped.length} proxy (chết hoặc ngoài Mexico).`);
    if (created.length) console.log(`Mở: node src/cli.mjs open ${created[0].profile.name}`);
    return;
  }
  if (!name) throw new Error('Thiếu tên profile. Xem --help');

  if (cmd === 'create') {
    const p = createProfile(name, { proxy: normalizeProxyLine(v.proxy), device: v.device, city: v.city });
    console.log(JSON.stringify(redact(p), null, 2));
  } else if (cmd === 'show') {
    const p = loadProfile(name);
    if (!p) throw new Error(`Không có profile "${name}"`);
    console.log(JSON.stringify(redact(p), null, 2));
  } else if (cmd === 'open') {
    const p = getOrCreate(name);
    await syncGeo(p);
    const ctx = await launchProfile(p, { engine: v.engine, headless: false });
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(v.url || 'https://www.google.com.mx/').catch((e) => console.warn(`Không mở được trang: ${e.message}`));
    console.log(`📱 Đang chạy "${p.name}" (${p.device}, ${v.engine}). Đóng cửa sổ để thoát.`);
    await new Promise((res) => ctx.on('close', res));
  } else if (cmd === 'audit') {
    const p = getOrCreate(name);
    const { raw, checks } = await runAudit(p, v.engine);
    if (v.json) console.log(JSON.stringify(raw, null, 2));
    let fails = 0;
    for (const [label, ok] of checks) { if (!ok) fails++; console.log(`${ok ? '✅' : '❌'} ${label}`); }
    console.log(`\n${checks.length - fails}/${checks.length} đạt (engine: ${v.engine})`);
    process.exitCode = fails ? 1 : 0;
  } else {
    throw new Error(`Lệnh không hợp lệ "${cmd}". Xem --help`);
  }
}

main().catch((e) => { console.error(`❌ ${e.message}`); process.exitCode = 1; });
