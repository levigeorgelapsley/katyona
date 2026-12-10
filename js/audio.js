// Song audio: download once (kept in IndexedDB, survives offline), play through an <audio> element
// (low memory even for 7-minute songs), and a smoothed song clock for the game.
// Why IndexedDB and not Cache Storage: the other sites on levigeorgelapsley.github.io share this
// storage, and their service workers delete every cache they don't own when they update.
import { AUDIO_REMOTE } from './config.js';

const LEGACY_CACHE = 'nf-audio-v1';     // where songs lived before; moved over on first read
const legacyUrl = (id) => new URL(`nf-audio/${id}.mp3`, location.href).href;
const DB_NAME = 'nf-songs', STORE = 'songs';

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }).catch((e) => { dbp = null; throw e; });
  }
  return dbp;
}
function tx(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
// stored as ArrayBuffer (older Safari versions were unreliable with Blobs in IndexedDB)
const idbGet = (id) => tx('readonly', (st) => st.get(id)).catch(() => undefined);
const idbHas = (id) => tx('readonly', (st) => st.count(id)).then((n) => n > 0).catch(() => false);
const idbPut = (id, buf) => tx('readwrite', (st) => st.put(buf, id));

export function audioKey() {
  // kept in the URL on purpose: a home-screen web app on iOS starts from that URL with its own storage
  const m = (location.search + location.hash).match(/k=([0-9a-f]{16,64})/i);
  if (m) localStorage.setItem('nf.key', m[1].toLowerCase());
  return localStorage.getItem('nf.key') || '';
}

function sources(id) {
  const list = [];
  // a copy served next to the game (laptop preview or the Pi itself)
  if (!location.hostname.endsWith('github.io')) list.push(`audio/${id}.mp3`);
  const k = audioKey();
  if (k) list.push(`${AUDIO_REMOTE}${k}/${id}.mp3`);
  return list;
}

/** True if there's somewhere to download songs from (a copy next to the game, or the key). */
export function canDownload() { return sources('x').length > 0; }

async function legacy(id) {
  if (!('caches' in window)) return null;
  try {
    const c = await caches.open(LEGACY_CACHE);
    const hit = await c.match(legacyUrl(id));
    if (!hit) return null;
    const buf = await hit.arrayBuffer();
    await idbPut(id, buf);
    await c.delete(legacyUrl(id));
    return buf;
  } catch (e) { return null; }
}

export async function isCached(id) {
  if (await idbHas(id)) return true;
  return !!(await legacy(id));
}

export async function clearCache() {
  try { await tx('readwrite', (st) => st.clear()); } catch (e) { /* none */ }
  if ('caches' in window) await caches.delete(LEGACY_CACHE);
}

/** Blob of the song: from the device, else downloaded (with progress 0..1) and kept. */
export async function getSong(id, onProgress) {
  const have = (await idbGet(id)) || (await legacy(id));
  if (have) return new Blob([have], { type: 'audio/mpeg' });
  const srcs = sources(id);
  if (!srcs.length) throw Object.assign(new Error('nolink'), { code: 'nolink' });
  let lastErr;
  for (const url of srcs) {
    try {
      const blob = await download(url, onProgress);
      try {
        await idbPut(id, await blob.arrayBuffer());
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      } catch (e) { /* storage full or private mode: still playable this time */ }
      return blob;
    } catch (e) { lastErr = e; }
  }
  throw Object.assign(lastErr || new Error('net'), { code: 'net' });
}

async function download(url, onProgress) {
  const res = await fetch(url, { mode: 'cors', cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const total = +res.headers.get('Content-Length') || 0;
  if (!res.body || !total || !onProgress) return res.blob();
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress(Math.min(1, got / total));
  }
  return new Blob(parts, { type: 'audio/mpeg' });
}

// ---------- short sound effects (Web Audio), unlocked on the first tap ----------
let ctx = null;
export function unlockAudio() {
  try {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state !== 'running') ctx.resume();
    // iOS: play one silent buffer inside the gesture
    const b = ctx.createBuffer(1, 1, 22050);
    const s = ctx.createBufferSource();
    s.buffer = b; s.connect(ctx.destination); s.start(0);
  } catch (e) { /* no Web Audio */ }
}

let noise = null;
export function sfx(kind) {
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  if (!noise) {
    noise = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.05));
  }
  const g = ctx.createGain();
  g.connect(ctx.destination);
  if (kind === 'miss') {
    // a dull detuned "clank" like a muted string
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(110 + Math.random() * 30, now);
    o.frequency.exponentialRampToValueAtTime(55, now + 0.15);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 900;
    o.connect(f); f.connect(g);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    o.start(now); o.stop(now + 0.2);
    const n = ctx.createBufferSource();
    n.buffer = noise; n.connect(g); n.start(now);
  } else if (kind === 'surge') {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(220, now);
    o.frequency.exponentialRampToValueAtTime(1760, now + 0.45);
    o.connect(g);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.2, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    o.start(now); o.stop(now + 0.65);
  }
}

// ---------- player + clock ----------
// 0.1 s of silence (8 kHz mono WAV) for unlocking the <audio> element on iOS
const SILENT = (() => {
  const n = 800, b = new Uint8Array(44 + n);
  const v = new DataView(b.buffer);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true);
  v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true); b.fill(128, 44);
  let s = ''; for (const x of b) s += String.fromCharCode(x);
  return 'data:audio/wav;base64,' + btoa(s);
})();

/** Wraps one <audio> element. time() is a smooth song clock in seconds (audio.currentTime only
 *  updates in steps on some devices), negative during the lead-in before the music starts. */
export class Player {
  constructor() {
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.playsInline = true;
    this.url = null;
    this.state = 'idle';     // idle | leadin | playing | paused
    this.base = 0;            // song time at perf time baseNow
    this.baseNow = 0;
    this.lastCt = -1;
    this.leadEnd = 0;
    this.onended = null;
    this.el.addEventListener('ended', () => { if (this.onended) this.onended(); });
  }
  load(blob) {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(blob);
    this.el.src = this.url;
    this.el.load();
    this.state = 'idle';
  }
  /** First tap in the app: play a silent clip on this element so iOS lets it play later. */
  unlock() {
    if (this.el.src) { this.prime(); return; }
    this.el.src = SILENT;
    this.el.muted = true;
    const p = this.el.play();
    if (p && p.catch) p.catch(() => {});
  }
  /** Call inside a tap: muted play+pause so a later play() without a gesture works on iOS. */
  prime() {
    if (!this.el.src) return this.unlock();
    this.el.muted = true;
    const p = this.el.play();
    const stopIt = () => { if (this.state === 'idle') { this.el.pause(); try { this.el.currentTime = 0; } catch (e) { /* */ } } };
    if (p && p.then) p.then(stopIt).catch(() => {});
    else stopIt();
  }
  start(leadIn) {
    this.el.pause();
    this.el.muted = false;
    try { this.el.currentTime = 0; } catch (e) { /* not loaded yet */ }
    this.state = 'leadin';
    this.base = -leadIn;
    this.baseNow = performance.now();
    this.lastCt = -1;
  }
  time() {
    const now = performance.now();
    if (this.state === 'leadin') {
      const t = this.base + (now - this.baseNow) / 1000;
      if (t >= 0) {
        this.state = 'playing';
        this.base = 0; this.baseNow = now; this.lastCt = -1;
        this.el.play().catch(() => {});
        return 0;
      }
      return t;
    }
    if (this.state === 'paused' || this.state === 'idle') return this.base;
    const ct = this.el.currentTime;
    const pred = this.base + (now - this.baseNow) / 1000;
    if (this.el.paused || this.el.readyState < 3) {
      // waiting for the element to actually start: hold the clock where the audio is
      this.base = Math.max(ct, Math.min(pred, ct + 0.05)); this.baseNow = now;
      return this.base;
    }
    if (ct !== this.lastCt) {
      this.lastCt = ct;
      const err = ct - pred;
      if (Math.abs(err) > 0.12) { this.base = ct; this.baseNow = now; return ct; }
      this.base += err * 0.08;       // gentle correction towards the element's clock
    }
    return this.base + (now - this.baseNow) / 1000;
  }
  pause() {
    if (this.state === 'playing' || this.state === 'leadin') {
      this.base = this.time();
      this.pausedFrom = this.state;
      this.state = 'paused';
      this.el.pause();
    }
  }
  resume() {
    if (this.state !== 'paused') return;
    this.baseNow = performance.now();
    if (this.base < 0) { this.state = 'leadin'; return; }
    this.state = 'playing';
    this.lastCt = -1;
    try { this.el.currentTime = this.base; } catch (e) { /* ignore */ }
    this.el.play().catch(() => {});
  }
  stop() {
    this.state = 'idle';
    this.el.pause();
  }
  duration() { return this.el.duration || 0; }
}
