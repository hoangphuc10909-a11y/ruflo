/**
 * iOS-Safari fingerprint layer, injected before any page script runs.
 *
 * The function is serialized (fn.toString()) and evaluated inside the page
 * AND inside wrapped workers, so it must be fully self-contained: no imports,
 * no closures over module scope. Everything it needs comes from `cfg`.
 *
 * Design rules:
 *  - Deterministic per profile (seeded PRNG) so the same profile always
 *    produces the same canvas/audio hashes, like a real device does.
 *  - Patched functions report native-looking toString() in the engine's own
 *    format (derived from a real native, not hard-coded).
 *  - Never fabricate an API the engine lacks; only hide or re-label.
 */
export function iosStealth(cfg) {
  'use strict';
  const G = globalThis;
  const isWindow = typeof window !== 'undefined' && typeof document !== 'undefined';
  const seed = cfg.seed >>> 0;
  const prng = (s) => () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // ---- native toString masking -------------------------------------------
  const fnToString = Function.prototype.toString;
  const fakes = new WeakMap();
  const navProto = Object.getPrototypeOf(G.navigator);
  const uaDesc = Object.getOwnPropertyDescriptor(navProto, 'userAgent');
  const getterTpl = uaDesc && uaDesc.get ? fnToString.call(uaDesc.get) : 'function get userAgent() { [native code] }';
  const fnTpl = fnToString.call(Math.max);
  const nativeGetter = (name) => getterTpl.replace('userAgent', name);
  const nativeFn = (name) => fnTpl.replace('max', name);

  const toStr = { toString() { return fakes.has(this) ? fakes.get(this) : fnToString.call(this); } }.toString;
  fakes.set(toStr, nativeFn('toString'));
  Object.defineProperty(Function.prototype, 'toString', {
    ...Object.getOwnPropertyDescriptor(Function.prototype, 'toString'), value: toStr,
  });

  const setGetter = (proto, prop, value) => {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, prop);
    const holder = { get [prop]() { return typeof value === 'function' ? value() : value; } };
    const g = Object.getOwnPropertyDescriptor(holder, prop).get;
    fakes.set(g, nativeGetter(prop));
    Object.defineProperty(proto, prop, {
      configurable: true, enumerable: d ? d.enumerable : true, get: g, set: d ? d.set : undefined,
    });
  };
  const hide = (obj, prop) => { try { if (obj && prop in obj) delete obj[prop]; } catch (_) { /* non-configurable */ } };
  const patchMethod = (proto, name, wrap) => {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || typeof d.value !== 'function') return;
    const orig = d.value;
    const replaced = { [name](...args) { return wrap.call(this, orig, args); } }[name];
    fakes.set(replaced, nativeFn(name));
    Object.defineProperty(replaced, 'length', { value: orig.length });
    Object.defineProperty(proto, name, { ...d, value: replaced });
  };

  // ---- navigator ---------------------------------------------------------
  const ua = cfg.userAgent;
  setGetter(navProto, 'userAgent', ua);
  setGetter(navProto, 'appVersion', ua.replace(/^Mozilla\//, ''));
  setGetter(navProto, 'platform', 'iPhone');
  setGetter(navProto, 'hardwareConcurrency', cfg.hardwareConcurrency);
  setGetter(navProto, 'language', cfg.languages[0]);
  const langs = Object.freeze(cfg.languages.slice());
  setGetter(navProto, 'languages', langs);
  if (isWindow) {
    setGetter(navProto, 'vendor', 'Apple Computer, Inc.');
    setGetter(navProto, 'vendorSub', '');
    setGetter(navProto, 'productSub', '20030107');
    setGetter(navProto, 'maxTouchPoints', 5);
    setGetter(navProto, 'webdriver', false);
  }
  // APIs iOS Safari does not expose. Hidden only if the engine has them.
  for (const p of ['deviceMemory', 'userAgentData', 'connection', 'getBattery', 'keyboard', 'hid', 'serial',
    'usb', 'bluetooth', 'scheduling', 'ink', 'presentation', 'managed', 'windowControlsOverlay',
    'virtualKeyboard', 'login', 'storageBuckets', 'getInstalledRelatedApps', 'doNotTrack', 'xr']) hide(navProto, p);
  if (cfg.engine !== 'webkit') hide(navProto, 'gpu'); // Chromium adapter info would leak the host GPU

  if (isWindow && cfg.engine !== 'webkit') {
    hide(G, 'chrome');
    for (const p of ['webkitRequestFileSystem', 'webkitResolveLocalFileSystemURL', 'documentPictureInPicture',
      'launchQueue', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) hide(G, p);
  }

  // ---- WebGL -------------------------------------------------------------
  const glParams = (isV2) => {
    const m = { 37445: cfg.webgl.unmaskedVendor, 37446: cfg.webgl.unmaskedRenderer, 7936: cfg.webgl.vendor, 7937: cfg.webgl.renderer };
    if (cfg.engine !== 'webkit') {
      m[7938] = isV2 ? 'WebGL 2.0' : 'WebGL 1.0';
      m[35724] = isV2 ? 'WebGL GLSL ES 3.00' : 'WebGL GLSL ES 1.0 (1.0)';
    }
    return m;
  };
  for (const [C, v2] of [[G.WebGLRenderingContext, false], [G.WebGL2RenderingContext, true]]) {
    if (!C) continue;
    const table = glParams(v2);
    patchMethod(C.prototype, 'getParameter', function (orig, args) {
      return Object.prototype.hasOwnProperty.call(table, args[0]) ? table[args[0]] : orig.apply(this, args);
    });
  }

  // ---- Canvas (stable per-profile noise; alpha-0 pixels untouched) ---------
  const noise = (data, w, h) => {
    const r = prng(seed ^ Math.imul(w, 73856093) ^ Math.imul(h, 19349663));
    for (let i = 0; i < data.length; i += 4) {
      const hit = r() < 0.015;
      const ch = (r() * 3) | 0;
      if (hit && data[i + 3] !== 0) data[i + ch] ^= 1;
    }
  };
  const C2D = G.CanvasRenderingContext2D && G.CanvasRenderingContext2D.prototype;
  const origGetImageData = C2D && C2D.getImageData;
  if (C2D) patchMethod(C2D, 'getImageData', function (orig, args) {
    const img = orig.apply(this, args); noise(img.data, img.width, img.height); return img;
  });
  const OC2D = G.OffscreenCanvasRenderingContext2D && G.OffscreenCanvasRenderingContext2D.prototype;
  if (OC2D) patchMethod(OC2D, 'getImageData', function (orig, args) {
    const img = orig.apply(this, args); noise(img.data, img.width, img.height); return img;
  });

  if (isWindow && G.HTMLCanvasElement) {
    const CP = HTMLCanvasElement.prototype;
    const origGetContext = CP.getContext;
    const used = new WeakSet();
    patchMethod(CP, 'getContext', function (orig, args) {
      const c = orig.apply(this, args); if (c) used.add(this); return c;
    });
    const noisyCopy = (canvas) => {
      const w = canvas.width, h = canvas.height;
      if (!used.has(canvas) || !w || !h || w * h > 4e6) return canvas;
      const tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      const t = origGetContext.call(tmp, '2d');
      t.drawImage(canvas, 0, 0);
      const img = origGetImageData.call(t, 0, 0, w, h);
      noise(img.data, w, h);
      t.putImageData(img, 0, 0);
      return tmp;
    };
    patchMethod(CP, 'toDataURL', function (orig, args) { return orig.apply(noisyCopy(this), args); });
    patchMethod(CP, 'toBlob', function (orig, args) { return orig.apply(noisyCopy(this), args); });
  }

  // ---- Audio -------------------------------------------------------------
  if (G.AudioBuffer) {
    const AB = AudioBuffer.prototype;
    const origGCD = AB.getChannelData;
    const done = new WeakSet();
    const noiseBuf = (buf) => {
      if (done.has(buf)) return;
      done.add(buf);
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const d = origGCD.call(buf, ch);
        const r = prng(seed ^ Math.imul(ch + 1, 2654435761));
        for (let i = 0; i < d.length; i += 97) d[i] += (r() - 0.5) * 2e-7;
      }
    };
    patchMethod(AB, 'getChannelData', function (orig, args) { noiseBuf(this); return orig.apply(this, args); });
    patchMethod(AB, 'copyFromChannel', function (orig, args) { noiseBuf(this); return orig.apply(this, args); });
  }
  if (G.AnalyserNode) patchMethod(AnalyserNode.prototype, 'getFloatFrequencyData', function (orig, args) {
    const out = orig.apply(this, args);
    const a = args[0], r = prng(seed);
    for (let i = 0; i < a.length; i += 13) a[i] += (r() - 0.5) * 1e-4;
    return out;
  });

  // ---- WebRTC: relay-only ICE => no STUN request outside the proxy -------
  const PC = G.RTCPeerConnection;
  if (isWindow && PC && cfg.webrtc !== 'off') {
    const force = (c) => Object.assign({}, c || {}, { iceTransportPolicy: 'relay' });
    const Wrapped = function RTCPeerConnection(config, ...rest) {
      if (!new.target) throw new TypeError("Failed to construct 'RTCPeerConnection': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
      return Reflect.construct(PC, [force(config), ...rest], new.target);
    };
    Object.setPrototypeOf(Wrapped, Object.getPrototypeOf(PC));
    for (const k of Object.getOwnPropertyNames(PC)) {
      if (!['prototype', 'name', 'length', 'arguments', 'caller'].includes(k)) {
        Object.defineProperty(Wrapped, k, Object.getOwnPropertyDescriptor(PC, k));
      }
    }
    Object.defineProperty(Wrapped, 'length', { value: PC.length });
    Wrapped.prototype = PC.prototype;
    Object.defineProperty(PC.prototype, 'constructor', { value: Wrapped, writable: true, configurable: true, enumerable: false });
    fakes.set(Wrapped, nativeFn('RTCPeerConnection'));
    patchMethod(PC.prototype, 'setConfiguration', function (orig, args) { return orig.call(this, force(args[0])); });
    const d = Object.getOwnPropertyDescriptor(G, 'RTCPeerConnection');
    Object.defineProperty(G, 'RTCPeerConnection', { ...d, value: Wrapped });
    if (G.webkitRTCPeerConnection) Object.defineProperty(G, 'webkitRTCPeerConnection', { ...d, value: Wrapped });
  }

  // ---- Workers: prepend this same layer so worker navigator matches ------
  if (isWindow && cfg.selfSrc && cfg.patchWorkers !== 'off') {
    const OrigURL = G.URL;
    const mkBlob = (src, type) => OrigURL.createObjectURL(new Blob([src], { type }));
    const shouldWrap = (u) => u.protocol === 'blob:' ||
      (cfg.patchWorkers === 'all' && (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === location.origin);
    const classicShim = (abs) => `(()=>{const B=${abs};const oi=self.importScripts;` +
      'self.importScripts=function importScripts(...a){return oi.apply(self,a.map(x=>new URL(x,B).href));};' +
      'const of=self.fetch;self.fetch=function fetch(i,o){return of.call(self,typeof i==="string"?new URL(i,B).href:i,o);};})();';
    const wrapWorker = (name) => {
      const Orig = G[name];
      if (!Orig) return;
      const W = function (url, opts) {
        if (!new.target) throw new TypeError(`Failed to construct '${name}': Please use the 'new' operator, this DOM object constructor cannot be called as a function.`);
        let u;
        try { u = new OrigURL(String(url), location.href); } catch (_) { return Reflect.construct(Orig, [url, opts], new.target); }
        if (!shouldWrap(u)) return Reflect.construct(Orig, [url, opts], new.target);
        const abs = JSON.stringify(u.href);
        const isModule = opts && typeof opts === 'object' && opts.type === 'module';
        let entry;
        if (isModule) {
          const pre = mkBlob(cfg.selfSrc, 'text/javascript');
          entry = mkBlob(`import ${JSON.stringify(pre)};\nimport ${abs};`, 'text/javascript');
        } else {
          entry = mkBlob(`${cfg.selfSrc}\n${classicShim(abs)}\nimportScripts(${abs});`, 'text/javascript');
        }
        try {
          return Reflect.construct(Orig, [entry, opts], new.target);
        } catch (_) {
          // e.g. page CSP forbids blob: workers -> keep the site working
          return Reflect.construct(Orig, [url, opts], new.target);
        }
      };
      Object.setPrototypeOf(W, Object.getPrototypeOf(Orig));
      Object.defineProperty(W, 'length', { value: Orig.length });
      W.prototype = Orig.prototype;
      Object.defineProperty(Orig.prototype, 'constructor', { value: W, writable: true, configurable: true, enumerable: false });
      fakes.set(W, nativeFn(name));
      const d = Object.getOwnPropertyDescriptor(G, name);
      Object.defineProperty(G, name, { ...d, value: W });
    };
    wrapWorker('Worker');
    wrapWorker('SharedWorker');
  }
}

/** Builds the arg passed to context.addInitScript(iosStealth, arg). */
export function buildStealthConfig(profile, engine) {
  const base = {
    seed: profile.seed,
    engine,
    userAgent: profile.userAgent,
    languages: profile.languages,
    hardwareConcurrency: profile.hardwareConcurrency,
    webgl: profile.webgl,
    webrtc: profile.webrtc || 'relay',
    patchWorkers: profile.patchWorkers || 'blob',
  };
  // Workers get the same layer (minus worker wrapping, which is window-only).
  base.selfSrc = `(${iosStealth.toString()})(${JSON.stringify({ ...base, selfSrc: null })});`;
  return base;
}
