/**
 * Self-audit: launches the profile headless, loads a local page over a fake
 * https origin (secure context, no network needed) and checks that every
 * surface tells the same "iPhone in Mexico" story — main thread AND worker.
 */
import { launchProfile } from './engine.mjs';

const AUDIT_URL = 'https://mx-audit.invalid/';

const PAGE = `<!doctype html><meta charset="utf-8"><title>audit</title><script>
window.collect = async () => {
  const n = navigator, out = {};
  out.userAgent = n.userAgent; out.platform = n.platform; out.vendor = n.vendor;
  out.maxTouchPoints = n.maxTouchPoints; out.hardwareConcurrency = n.hardwareConcurrency;
  out.languages = [...n.languages]; out.webdriver = n.webdriver;
  out.hasUAData = 'userAgentData' in n; out.hasDeviceMemory = 'deviceMemory' in n;
  out.hasChrome = 'chrome' in window; out.hasBattery = 'getBattery' in n;
  out.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  out.intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
  out.tzOffsetMin = new Date().getTimezoneOffset();
  out.screen = [screen.width, screen.height, devicePixelRatio];
  out.viewport = [innerWidth, innerHeight];
  out.pointerCoarse = matchMedia('(pointer: coarse)').matches;
  out.hoverNone = matchMedia('(hover: none)').matches;
  out.touchEvent = 'ontouchstart' in window;
  const gl = document.createElement('canvas').getContext('webgl');
  if (gl) {
    out.glVendor = gl.getParameter(37445); out.glRenderer = gl.getParameter(37446);
    out.glVersion = gl.getParameter(gl.VERSION);
  }
  const draw = () => { const c = document.createElement('canvas'); c.width = 220; c.height = 40;
    const x = c.getContext('2d'); x.fillStyle = '#f60'; x.fillRect(0, 0, 220, 40);
    x.fillStyle = '#069'; x.font = '16px Arial'; x.fillText('Hola México 🌮', 4, 24); return c.toDataURL(); };
  const h = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
  out.canvasHash = await h(draw()); out.canvasStable = out.canvasHash === await h(draw());
  out.getterToString = Function.prototype.toString.call(Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform').get);
  out.worker = await new Promise((res) => {
    const src = 'postMessage({ua:navigator.userAgent,platform:navigator.platform,hc:navigator.hardwareConcurrency,langs:[...navigator.languages],uaData:"userAgentData" in navigator,tz:Intl.DateTimeFormat().resolvedOptions().timeZone})';
    try { const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = (e) => res(e.data); w.onerror = (e) => res({ error: String(e.message || 'worker error') });
      setTimeout(() => res({ error: 'timeout' }), 4000);
    } catch (e) { res({ error: String(e) }); }
  });
  out.geo = await new Promise((res) => navigator.geolocation.getCurrentPosition(
    (p) => res({ lat: p.coords.latitude, lon: p.coords.longitude }), (e) => res({ error: e.message }), { timeout: 4000 }));
  out.rtcCandidates = await new Promise((res) => {
    try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      const found = []; pc.createDataChannel('x');
      pc.onicecandidate = (e) => { if (e.candidate && e.candidate.candidate) found.push(e.candidate.candidate.split(' ')[7]); };
      pc.createOffer().then((o) => pc.setLocalDescription(o));
      setTimeout(() => { pc.close(); res(found); }, 2500);
    } catch (e) { res(['error:' + e]); }
  });
  return out;
};
</script>`;

const MX_TZ = /^America\/(Mexico_City|Monterrey|Merida|Cancun|Tijuana|Hermosillo|Chihuahua|Ciudad_Juarez|Mazatlan|Matamoros|Ojinaga|Bahia_Banderas)$/;

export function evaluate(r, profile) {
  const w = r.worker || {};
  return [
    ['UA là iPhone Safari', /iPhone.*Version\/\d+.*Mobile.*Safari/.test(r.userAgent)],
    ['navigator.platform = iPhone', r.platform === 'iPhone'],
    ['vendor = Apple', r.vendor === 'Apple Computer, Inc.'],
    ['Cảm ứng (maxTouchPoints>0)', r.maxTouchPoints > 0 && r.touchEvent],
    ['Không có webdriver', r.webdriver === false],
    ['Không lộ API Chrome (userAgentData/deviceMemory/chrome/battery)', !r.hasUAData && !r.hasDeviceMemory && !r.hasChrome && !r.hasBattery],
    ['Ngôn ngữ es-MX', r.languages[0] === 'es-MX' && /^es-MX/.test(r.intlLocale)],
    ['Múi giờ Mexico', MX_TZ.test(r.timezone) && r.timezone === profile.timezoneId],
    ['Màn hình iPhone (DPR>=2)', r.screen[2] >= 2 && r.screen[0] < 500],
    ['CSS pointer coarse / hover none', r.pointerCoarse && r.hoverNone],
    ['WebGL = Apple GPU', r.glVendor === 'Apple Inc.' && r.glRenderer === 'Apple GPU'],
    ['Canvas ổn định theo profile', r.canvasStable],
    ['Getter giả trông như native', /native code/.test(r.getterToString)],
    ['Worker khớp main thread', !w.error && w.platform === 'iPhone' && w.ua === r.userAgent && w.hc === r.hardwareConcurrency && !w.uaData && w.tz === r.timezone],
    ['GPS trong Mexico', !r.geo.error && r.geo.lat > 14 && r.geo.lat < 33 && r.geo.lon > -118.5 && r.geo.lon < -86],
    ['WebRTC không lộ IP thật', r.rtcCandidates.every((t) => t === 'relay')],
  ];
}

export async function runAudit(profile, engine) {
  const ctx = await launchProfile(profile, { engine, headless: true });
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.route(AUDIT_URL, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: PAGE }));
    await page.goto(AUDIT_URL);
    const raw = await page.evaluate(() => window.collect());
    return { raw, checks: evaluate(raw, profile) };
  } finally {
    await ctx.close();
  }
}
