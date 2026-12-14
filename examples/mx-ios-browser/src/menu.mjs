/**
 * Interactive menu for people who don't want to type commands.
 * Launched by start.bat (Windows) / start.command (macOS).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { listProfiles } from './profile.mjs';
import { normalizeProxyLine, readProxySource } from './proxies.mjs';

const CLI = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });

// Line queue: works for typing AND for pasting many lines at once.
const queue = [];
const waiters = [];
let closed = false;
rl.on('line', (l) => (waiters.length ? waiters.shift()(l) : queue.push(l)));
rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()('q'); });
const ask = (prompt) => {
  stdout.write(prompt);
  if (queue.length) return Promise.resolve(queue.shift());
  if (closed) return Promise.resolve('q');
  return new Promise((res) => waiters.push(res));
};

const run = (args) => spawnSync(process.execPath, [CLI, ...args], { stdio: 'inherit' });

/** Each profile opens in its own window so several can run at once. */
function openProfile(name) {
  if (process.platform === 'win32') {
    // name is validated to [a-zA-Z0-9_-]; outer quotes are stripped by cmd /k.
    const inner = `""${process.execPath}" "${CLI}" open ${name}"`;
    spawn('cmd.exe', ['/c', `start "${name}" cmd /k ${inner}`],
      { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    console.log(`📱 Đang mở "${name}" trong cửa sổ mới...`);
  } else {
    spawn(process.execPath, [CLI, 'open', name], { stdio: 'inherit' });
  }
}

async function pickProfile(profiles, label) {
  const a = (await ask(`Số profile cần ${label}: `)).trim();
  const p = profiles[Number(a) - 1];
  if (!p) console.log('Số không hợp lệ.');
  return p;
}

async function askProxies() {
  console.log('Dán proxy, mỗi dòng 1 proxy. Nhấn Enter ở dòng trống để xong:');
  const lines = [];
  for (;;) {
    const l = (await ask('> ')).trim();
    if (!l || (closed && !queue.length && l === 'q')) break;
    lines.push(l);
  }
  return lines;
}

function looksLikeProxyInput(s) {
  try { if (readProxySource(s)) return true; } catch (_) { return true; }
  if (/[\\/]/.test(s) && !/^[a-z0-9]+:\/\//i.test(s)) return true; // a path that doesn't exist -> import explains
  try { return Boolean(normalizeProxyLine(s)); } catch (_) { return false; }
}

async function main() {
  // First run: proxies.txt next to start.bat is imported automatically.
  const autoFile = fileURLToPath(new URL('../proxies.txt', import.meta.url));
  if (!listProfiles().length && existsSync(autoFile)) {
    console.log('📥 Tự nhập proxy từ proxies.txt ...');
    run(['import', autoFile]);
  }
  for (;;) {
    const profiles = listProfiles();
    console.log('\n══════ MXIOS — iPhone tại Mexico ══════');
    if (!profiles.length) console.log('  (chưa có profile — chọn "i" để nhập proxy)');
    profiles.forEach((p, i) => {
      const proxy = p.proxy ? p.proxy.server.replace(/^[a-z0-9]+:\/\//, '') : 'KHÔNG CÓ PROXY';
      console.log(`  ${String(i + 1).padStart(2)}) ${p.name.padEnd(10)} ${p.device.padEnd(18)} ${p.city.padEnd(18)} ${proxy}`);
    });
    console.log('\n  [số] mở profile   i) nhập proxy   c) kiểm tra proxy   a) kiểm tra vân tay   q) thoát');
    const raw = (await ask('Chọn: ')).replace(/`/g, '').trim();
    if (!raw) continue;
    const a = raw.toLowerCase();

    if (a === 'q') break;
    if (a === 'i') {
      const lines = await askProxies();
      if (lines.length) run(['import', ...lines]);
    } else if (a === 'c') {
      run(['check-proxy']);
    } else if (a === 'a') {
      const p = await pickProfile(profiles, 'kiểm tra');
      if (p) run(['audit', p.name]);
    } else if (/^\d+$/.test(a) && profiles[Number(a) - 1]) {
      openProfile(profiles[Number(a) - 1].name);
    } else if (looksLikeProxyInput(raw)) {
      // A path or proxies pasted straight into "Chọn:" -> import them,
      // including any further lines pasted in the same go.
      const more = [];
      while (queue.length && looksLikeProxyInput(queue[0].trim())) more.push(queue.shift().trim());
      const items = [raw, ...more];
      run(['import', ...items]);
    } else {
      console.log('Lựa chọn không hợp lệ. Gõ i để nhập proxy, hoặc dán đường dẫn file proxy.');
    }
  }
  rl.close();
}

main().catch((e) => { console.error(`❌ ${e.message}`); process.exitCode = 1; });
