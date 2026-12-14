/**
 * Launches a persistent browser context for a profile.
 *
 * Engines:
 *  - webkit   (default, recommended): Safari's own engine, so JS/CSS feature
 *             surface already matches iOS Safari. Least to fake.
 *  - chromium: Playwright's Chromium with iOS emulation on top. Weaker: many
 *             Chromium-only APIs and the TLS fingerprint still say "Chrome".
 *  - brave:   Same as chromium but runs your installed Brave binary.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { profileDir } from './profile.mjs';
import { buildStealthConfig, iosStealth } from './stealth/ios-stealth.mjs';

const require = createRequire(import.meta.url);

const BRAVE_PATHS = {
  win32: [
    join(process.env.PROGRAMFILES || 'C:\\Program Files', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ],
  darwin: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
  linux: ['/usr/bin/brave-browser', '/usr/bin/brave', '/snap/bin/brave', '/opt/brave.com/brave/brave'],
};

export function findBrave() {
  if (process.env.BRAVE_PATH) return process.env.BRAVE_PATH;
  return (BRAVE_PATHS[process.platform] || []).find((p) => p && existsSync(p)) || null;
}

export function contextOptions(profile) {
  const { devices } = require('playwright');
  const d = devices[profile.device];
  if (!d) throw new Error(`Unknown device ${profile.device}`);
  return {
    userAgent: profile.userAgent,
    viewport: d.viewport,
    screen: d.screen,
    deviceScaleFactor: d.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
    locale: profile.locale,
    timezoneId: profile.timezoneId,
    geolocation: profile.geolocation,
    permissions: ['geolocation'],
    colorScheme: 'light',
    extraHTTPHeaders: { 'Accept-Language': profile.acceptLanguage },
    proxy: profile.proxy || undefined,
  };
}

export async function launchProfile(profile, { engine = 'webkit', headless = false } = {}) {
  const pw = require('playwright');
  const opts = { ...contextOptions(profile), headless };
  let browserType;
  if (engine === 'webkit') {
    browserType = pw.webkit;
  } else if (engine === 'chromium' || engine === 'brave') {
    browserType = pw.chromium;
    opts.ignoreDefaultArgs = ['--enable-automation'];
    opts.args = [
      '--disable-blink-features=AutomationControlled',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      `--lang=${profile.locale}`,
    ];
    if (engine === 'brave') {
      const bin = findBrave();
      if (!bin) throw new Error('Brave not found. Install Brave or set BRAVE_PATH to brave.exe / Brave Browser binary.');
      opts.executablePath = bin;
    }
  } else {
    throw new Error(`Unknown engine "${engine}" (webkit | chromium | brave)`);
  }

  // Separate data dir per engine: cookies/storage formats are not shared.
  const dataDir = join(profileDir(profile.name), `data-${engine}`);
  const context = await browserType.launchPersistentContext(dataDir, opts);
  await context.addInitScript(iosStealth, buildStealthConfig(profile, engine === 'webkit' ? 'webkit' : 'chromium'));
  return context;
}
