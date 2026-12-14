#!/usr/bin/env node
/**
 * mxios — iPhone/Mexico browser profiles.
 *
 *   node src/cli.mjs create <name> [--proxy URL] [--device "iPhone 15 Pro"] [--city cdmx]
 *   node src/cli.mjs open   <name> [--engine webkit|chromium|brave] [--url URL] [--no-geo-sync] [--allow-non-mx]
 *   node src/cli.mjs audit  <name> [--engine ...]
 *   node src/cli.mjs list
 *   node src/cli.mjs show   <name>
 */
import { parseArgs } from 'node:util';
import { createProfile, listProfiles, loadProfile, parseProxy, saveProfile, applyIpGeo, MX } from './profile.mjs';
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
  show <tên>    Xem chi tiết profile (ẩn mật khẩu proxy)`;

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    proxy: { type: 'string' }, device: { type: 'string' }, city: { type: 'string' },
    engine: { type: 'string', default: 'webkit' }, url: { type: 'string' },
    'no-geo-sync': { type: 'boolean', default: false }, 'allow-non-mx': { type: 'boolean', default: false },
    workers: { type: 'string' }, json: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
  },
});
const [cmd, name] = positionals;

const redact = (p) => ({ ...p, proxy: p.proxy ? { ...p.proxy, password: p.proxy.password ? '***' : undefined } : null });

async function syncGeo(profile) {
  if (!profile.proxy) {
    console.warn('⚠  KHÔNG có proxy: trang web sẽ thấy IP thật của bạn (không phải Mexico).');
    console.warn('   Múi giờ/GPS Mexico + IP Việt Nam = mâu thuẫn, dễ bị đánh dấu. Dùng --proxy với IP Mexico.');
    return;
  }
  if (v['no-geo-sync']) return;
  const ip = await lookupExitIp(profile.proxy);
  console.log(`🌐 IP proxy: ${ip.ip} — ${ip.city}, ${ip.region}, ${ip.country} (${ip.timezone})`);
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
    p = createProfile(n, { proxy: parseProxy(v.proxy), device: v.device, city: v.city });
    console.log(`✨ Đã tạo profile "${n}": ${p.device}, Safari ${p.safariVersion}, ${p.city}`);
  } else if (v.proxy) {
    p.proxy = parseProxy(v.proxy);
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
  if (!name) throw new Error('Thiếu tên profile. Xem --help');

  if (cmd === 'create') {
    const p = createProfile(name, { proxy: parseProxy(v.proxy), device: v.device, city: v.city });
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
