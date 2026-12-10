// The game: perspective note highway on a 2D canvas, multi-touch lanes, scoring, effects.
import { t } from './i18n.js';
import { sfx } from './audio.js';

const FONT = '"Avenir Next Condensed", "Avenir Next", "Arial Narrow", "Roboto Condensed", "Helvetica Neue", sans-serif';
const COLORS = ['#2bea52', '#ff2d44', '#ffe02e', '#2f8dff', '#ff8a1c'];
const GLOW = ['#9dffb1', '#ff9aa6', '#fff3a0', '#9cc9ff', '#ffc488'];
const SURGE_COL = '#38f2ff';
const WIN = { perfect: 0.05, great: 0.09, good: 0.135 };
const SPEED_T = [0, 2.7, 2.15, 1.75, 1.45, 1.2];   // seconds of lookahead per speed setting 1..5
const K = 2.6;                                     // perspective strength

function makeGem(color, glow, star) {
  const c = document.createElement('canvas');
  c.width = 160; c.height = 96;
  const g = c.getContext('2d');
  const cx = 80, cy = 44, rx = 70, ry = 34;
  // shadow / thickness
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.beginPath(); g.ellipse(cx, cy + 12, rx, ry, 0, 0, Math.PI * 2); g.fill();
  // silver rim
  let gr = g.createLinearGradient(0, cy - ry, 0, cy + ry);
  gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.5, '#9aa3b5'); gr.addColorStop(1, '#3a4050');
  g.fillStyle = gr;
  g.beginPath(); g.ellipse(cx, cy + 4, rx, ry, 0, 0, Math.PI * 2); g.fill();
  // coloured body
  gr = g.createRadialGradient(cx - 18, cy - 14, 4, cx, cy, rx);
  gr.addColorStop(0, star ? '#ffffff' : glow);
  gr.addColorStop(0.45, star ? glow : color);
  gr.addColorStop(1, star ? color : shade(color, -0.45));
  g.fillStyle = gr;
  g.beginPath(); g.ellipse(cx, cy, rx * 0.86, ry * 0.8, 0, 0, Math.PI * 2); g.fill();
  if (star) {
    g.save(); g.translate(cx, cy); g.scale(1, ry / rx);
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 20 : 46, a = -Math.PI / 2 + i * Math.PI / 5;
      g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.closePath(); g.fill(); g.restore();
  } else {
    // centre cap
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.beginPath(); g.ellipse(cx, cy, 24, 12, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#15151c';
    g.beginPath(); g.ellipse(cx, cy, 17, 8.5, 0, 0, Math.PI * 2); g.fill();
  }
  // specular
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.beginPath(); g.ellipse(cx - 22, cy - 16, 26, 7, -0.15, 0, Math.PI * 2); g.fill();
  return c;
}

function makeFlame() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 192;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 150, 4, 64, 120, 110);
  gr.addColorStop(0, 'rgba(255,255,240,1)');
  gr.addColorStop(0.2, 'rgba(255,220,90,0.95)');
  gr.addColorStop(0.5, 'rgba(255,110,20,0.6)');
  gr.addColorStop(1, 'rgba(255,40,0,0)');
  g.fillStyle = gr;
  g.beginPath();
  g.moveTo(64, 0);
  g.bezierCurveTo(100, 60, 128, 110, 110, 160);
  g.quadraticCurveTo(64, 200, 18, 160);
  g.bezierCurveTo(0, 110, 28, 60, 64, 0);
  g.fill();
  return c;
}

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const m = f < 0 ? 0 : 255, a = Math.abs(f);
  r = Math.round(r + (m - r) * a); g = Math.round(g + (m - g) * a); b = Math.round(b + (m - b) * a);
  return `rgb(${r},${g},${b})`;
}

function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

export class Game {
  constructor(canvas, hooks) {
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    this.hooks = hooks;           // { onEnd(result), onFail(), settings() }
    this.gems = COLORS.map((c, i) => makeGem(c, GLOW[i], false));
    this.starGems = COLORS.map((c, i) => makeGem(c, GLOW[i], true));
    this.surgeGem = makeGem('#13c6e6', '#b8fbff', false);
    this.surgeStar = makeGem('#13c6e6', '#e6feff', true);
    this.flame = makeFlame();
    this.running = false;
    this.pointers = new Map();
    this.frame = this.frame.bind(this);
    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('lostpointercapture', (e) => this.up(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.key(e, true));
    window.addEventListener('keyup', (e) => this.key(e, false));
    this.resize();
  }

  // ---------------- setup ----------------
  start(song, diff, player) {
    const ch = song.charts[diff];
    this.song = song;
    this.diff = diff;
    this.player = player;
    this.N = ch.lanes;
    this.colorIdx = this.N === 3 ? [0, 1, 2] : this.N === 4 ? [0, 1, 2, 3] : [0, 1, 2, 3, 4];
    this.beatS = 60 / song.bpm;
    this.notes = ch.notes.map(([ms, lane, len, flags]) => ({
      t: ms / 1000, lane, len: len / 1000, star: !!(flags & 1),
      hit: false, missed: false, holding: false, heldTo: 0, dropped: false, pid: null,
    }));
    this.lanes = Array.from({ length: this.N }, () => []);
    this.notes.forEach((n) => this.lanes[n.lane].push(n));
    this.ptr = new Array(this.N).fill(0);
    // surge phrases: runs of star notes
    let pid = -1, prevStar = false;
    this.phrases = [];
    for (const n of this.notes) {
      if (n.star && !prevStar) { pid++; this.phrases.push({ total: 0, hit: 0, failed: false }); }
      if (n.star) { n.phrase = pid; this.phrases[pid].total++; }
      prevStar = n.star;
    }
    const last = this.notes.reduce((m, n) => Math.max(m, n.t + n.len), 0);
    this.endT = Math.min(song.duration, last + 2.5);
    this.beats = song.beats.map((ms) => ms / 1000);
    this.barPhase = song.barPhase;
    this.score = 0; this.streak = 0; this.maxStreak = 0;
    this.counts = { perfect: 0, great: 0, good: 0, miss: 0 };
    this.meter = 0.6;
    this.surge = 0; this.surgeOn = false;
    this.holdBase = 0;
    this.notes.forEach((n) => { this.holdBase += n.len / this.beatS * 25; });
    this.pressed = new Array(this.N).fill(0);
    this.keyDown = new Set();
    this.flash = new Array(this.N).fill(0);
    this.flameT = new Array(this.N).fill(-9);
    this.parts = [];
    this.pops = [];
    this.banner = null;
    this.shake = 0; this.missFlash = 0; this.surgeFlash = 0;
    this.lastBeatIdx = -1; this.beatPulse = 0;
    this.failed = false; this.noFailNow = false;
    this.pointers.clear();
    this.lastNow = performance.now();
    this.prevGT = -3;
    this.ended = false;
    player.onended = () => this.finish();
    player.start(2.6);
    this.banner = { text: song.title, sub: song.artist, t0: performance.now(), dur: 2600, big: true };
    this.resize();
    this.running = true;
    requestAnimationFrame(this.frame);
  }

  stop() { this.running = false; }

  resize() {
    const W = window.innerWidth, H = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    while (W * H * dpr * dpr > 3.4e6 && dpr > 1) dpr -= 0.25;
    this.cv.width = Math.round(W * dpr);
    this.cv.height = Math.round(H * dpr);
    this.cv.style.width = W + 'px';
    this.cv.style.height = H + 'px';
    this.dpr = dpr; this.W = W; this.H = H;
    this.portrait = H > W * 1.05;
    this.cx = W / 2;
    this.strikeY = H * (this.portrait ? 0.84 : 0.85);
    this.farY = H * (this.portrait ? 0.2 : 0.07);
    this.hw = this.portrait ? Math.min(W * 0.47, H * 0.36) : Math.min(W * 0.355, H * 0.6);
    this.vy = (this.farY * (1 + K) - this.strikeY) / K;
    this.bgGrad = null;
  }

  proj(d, u) {
    const s = 1 / (1 + d * K);
    return [this.cx + u * this.hw * s, this.vy + (this.strikeY - this.vy) * s, s];
  }
  laneU(i) { return -1 + (2 * i + 1) / this.N; }

  // ---------------- input ----------------
  laneAt(x) {
    const u = (x - this.cx) / this.hw;
    return Math.max(0, Math.min(this.N - 1, Math.floor((u + 1) / 2 * this.N)));
  }
  surgeBtn() {
    if (this.portrait) return { x: this.W - 64, y: this.H * 0.12, r: 44 };
    return { x: this.cx + this.hw + (this.W - this.cx - this.hw) / 2, y: this.H * 0.62, r: Math.min(56, (this.W - this.cx - this.hw) * 0.32) };
  }
  down(e) {
    if (!this.running) return;
    e.preventDefault();
    try { this.cv.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const b = this.surgeBtn();
    if (Math.hypot(e.clientX - b.x, e.clientY - b.y) < b.r * 1.3 && this.surge >= 0.5 && !this.surgeOn) {
      this.activateSurge();
      return;
    }
    // the top HUD strip is not a lane in portrait
    if (this.portrait && e.clientY < this.H * 0.18) return;
    const lane = this.laneAt(e.clientX);
    this.pointers.set(e.pointerId, lane);
    this.pressed[lane]++;
    this.tap(lane, e.pointerId);
  }
  up(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const lane = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    this.pressed[lane] = Math.max(0, this.pressed[lane] - 1);
    this.release(e.pointerId);
  }
  key(e, isDown) {
    // keyboard for testing on a laptop: A S D F G (or 1-5), space = surge
    if (!this.running) return;
    const map = { a: 0, s: 1, d: 2, f: 3, g: 4, 1: 0, 2: 1, 3: 2, 4: 3, 5: 4 };
    const k = e.key.toLowerCase();
    if (k === ' ' && isDown) { if (this.surge >= 0.5 && !this.surgeOn) this.activateSurge(); return; }
    if (!(k in map) || map[k] >= this.N) return;
    const lane = map[k], id = 'k' + k;
    if (isDown) {
      if (this.keyDown.has(k)) return;
      this.keyDown.add(k); this.pressed[lane]++; this.tap(lane, id);
    } else {
      this.keyDown.delete(k); this.pressed[lane] = Math.max(0, this.pressed[lane] - 1); this.release(id);
    }
  }

  gameTime() {
    const s = this.hooks.settings();
    return this.player.time() - s.offset / 1000;
  }

  tap(lane, pid) {
    const gt = this.gameTime();
    const list = this.lanes[lane];
    let i = this.ptr[lane];
    while (i < list.length && (list[i].hit || list[i].missed)) i++;
    const n = list[i];
    if (n && Math.abs(n.t - gt) <= WIN.good) {
      this.hit(n, gt - n.t, pid);
    } else {
      this.meter = Math.max(0, this.meter - 0.006);   // ghost tap: tiny penalty, streak kept
      this.flash[lane] = Math.max(this.flash[lane], 0.25);
    }
  }

  release(pid) {
    for (const n of this.notes) {
      if (n.holding && n.pid === pid) {
        n.holding = false;
        const left = n.t + n.len - this.gameTime();
        if (left > 0.12) n.dropped = true;
      }
    }
  }

  mult() { return Math.min(4, 1 + Math.floor(this.streak / 10)) * (this.surgeOn ? 2 : 1); }

  hit(n, dt, pid) {
    n.hit = true;
    const a = Math.abs(dt);
    const j = a <= WIN.perfect ? 'perfect' : a <= WIN.great ? 'great' : 'good';
    this.counts[j]++;
    this.streak++;
    this.maxStreak = Math.max(this.maxStreak, this.streak);
    this.score += 50 * this.mult();
    this.meter = Math.min(1, this.meter + (this.surgeOn ? 0.03 : 0.02));
    if (n.len > 0) { n.holding = true; n.pid = pid; n.heldTo = n.t; }
    if (n.star) {
      const ph = this.phrases[n.phrase];
      ph.hit++;
      if (ph.hit === ph.total && !ph.failed) {
        const before = this.surge;
        this.surge = Math.min(1, this.surge + 0.25);
        this.surgeFlash = 1;
        if (before < 0.5 && this.surge >= 0.5 && !this.surgeOn) this.say(t('surgeReady'), SURGE_COL);
      }
    }
    const [x, y, s] = this.proj(0, this.laneU(n.lane));
    const col = this.surgeOn ? SURGE_COL : COLORS[this.colorIdx[n.lane]];
    this.flash[n.lane] = 1;
    this.flameT[n.lane] = performance.now();
    const cnt = j === 'perfect' ? 18 : 11;
    for (let k = 0; k < cnt && this.parts.length < 400; k++) {
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const v = 180 + Math.random() * 520;
      this.parts.push({ x, y, vx: Math.cos(ang) * v, vy: Math.sin(ang) * v, life: 0, max: 0.35 + Math.random() * 0.4,
        col: Math.random() < 0.35 ? '#ffffff' : col, sz: 2 + Math.random() * 3.5 });
    }
    this.pops.push({ text: t(j), x, y: y - 70 * s, t0: performance.now(), col: j === 'perfect' ? '#fff6a8' : j === 'great' ? '#9ff7ff' : '#d6d6e6' });
    if (this.streak > 0 && this.streak % 50 === 0) this.say(`${this.streak} ${t('streak')}`, '#ffd23a');
  }

  miss(n) {
    n.missed = true;
    this.counts.miss++;
    if (this.streak >= 10) this.shake = 1;
    this.streak = 0;
    const loss = { easy: 0.025, medium: 0.032, hard: 0.04, expert: 0.045 }[this.diff];
    this.meter = Math.max(0, this.meter - loss);
    this.missFlash = 1;
    if (n.star) this.phrases[n.phrase].failed = true;
    if (this.hooks.settings().sounds) sfx('miss');
  }

  activateSurge() {
    this.surgeOn = true;
    this.surgeFlash = 1.5;
    sfx('surge');
    this.say(t('surge') + '!', SURGE_COL);
  }

  say(text, col) { this.banner = { text, col, t0: performance.now(), dur: 1700 }; }

  // ---------------- loop ----------------
  frame() {
    if (!this.running) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastNow) / 1000);
    this.lastNow = now;
    const gt = this.gameTime();
    if (this.player.state === 'playing' || this.player.state === 'leadin') this.update(gt, dt);
    this.render(gt, dt, now);
    requestAnimationFrame(this.frame);
  }

  update(gt, dt) {
    // misses
    for (let l = 0; l < this.N; l++) {
      const list = this.lanes[l];
      let i = this.ptr[l];
      while (i < list.length && (list[i].hit || list[i].missed || gt > list[i].t + WIN.good)) {
        if (!list[i].hit && !list[i].missed) this.miss(list[i]);
        i++;
      }
      this.ptr[l] = i;
    }
    // sustains
    const sm = this.mult();
    for (let l = 0; l < this.N; l++) {
      const list = this.lanes[l];
      for (let i = Math.max(0, this.ptr[l] - 6); i < Math.min(list.length, this.ptr[l] + 2); i++) {
        const n = list[i];
        if (!n.holding) continue;
        const end = n.t + n.len;
        const to = Math.min(gt, end);
        if (to > n.heldTo) {
          this.score += (to - n.heldTo) / this.beatS * 25 * sm;
          n.heldTo = to;
          if (Math.random() < 0.5 && this.parts.length < 400) {
            const [x, y] = this.proj(0, this.laneU(l));
            this.parts.push({ x: x + (Math.random() - 0.5) * 20, y, vx: (Math.random() - 0.5) * 120, vy: -150 - Math.random() * 250,
              life: 0, max: 0.3, col: this.surgeOn ? SURGE_COL : GLOW[this.colorIdx[l]], sz: 2 + Math.random() * 2 });
          }
          this.flash[l] = Math.max(this.flash[l], 0.55);
        }
        if (gt >= end) n.holding = false;
      }
    }
    // surge drains over 8 bars when full
    if (this.surgeOn) {
      this.surge -= dt / (32 * this.beatS);
      if (this.surge <= 0) { this.surge = 0; this.surgeOn = false; }
    }
    // beat pulse
    while (this.lastBeatIdx + 1 < this.beats.length && this.beats[this.lastBeatIdx + 1] <= gt) {
      this.lastBeatIdx++;
      this.beatPulse = ((this.lastBeatIdx - this.barPhase) % 4 + 4) % 4 === 0 ? 1 : 0.6;
    }
    // fail / end
    if (this.meter <= 0 && !this.hooks.settings().noFail && !this.noFailNow && !this.failed) {
      this.failed = true;
      this.player.pause();
      this.hooks.onFail();
    }
    if (gt >= this.endT) this.finish();
  }

  continueNoFail() {
    this.noFailNow = true;
    this.failed = false;
    this.meter = 0.3;
    this.player.resume();
  }

  finish() {
    if (this.ended) return;
    this.ended = true;
    this.running = false;
    this.player.stop();
    const total = this.notes.length;
    const hits = total - this.counts.miss - this.notes.filter((n) => !n.hit && !n.missed).length;
    const base = total * 50 + this.holdBase;
    const ratio = this.score / base;
    const stars = ratio >= 2.8 ? 5 : ratio >= 2.0 ? 4 : ratio >= 1.2 ? 3 : ratio >= 0.6 ? 2 : 1;
    this.hooks.onEnd({
      score: Math.round(this.score), stars, hitPct: total ? hits / total : 0, counts: { ...this.counts },
      maxStreak: this.maxStreak, fc: this.counts.miss === 0 && hits === total, total,
      noFail: this.noFailNow || this.hooks.settings().noFail,
    });
  }

  // ---------------- drawing ----------------
  render(gt, dt, now) {
    const g = this.g, W = this.W, H = this.H;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.beatPulse *= Math.pow(0.02, dt);
    this.missFlash *= Math.pow(0.01, dt);
    this.surgeFlash *= Math.pow(0.05, dt);
    this.shake *= Math.pow(0.005, dt);
    for (let l = 0; l < this.N; l++) this.flash[l] *= Math.pow(0.004, dt);

    this.drawBackground(g, W, H, gt, now);
    g.save();
    if (this.shake > 0.02) g.translate(Math.sin(now / 18) * 7 * this.shake, Math.cos(now / 23) * 4 * this.shake);
    const T = SPEED_T[this.hooks.settings().speed] || SPEED_T[3];
    this.drawHighway(g, gt, T, now);
    this.drawNotes(g, gt, T, now);
    this.drawFrets(g, now);
    this.drawParticles(g, dt, now);
    g.restore();
    this.drawHUD(g, W, H, gt, now);
  }

  drawBackground(g, W, H, gt, now) {
    if (!this.bgGrad) {
      this.bgGrad = g.createLinearGradient(0, 0, 0, H);
      this.bgGrad.addColorStop(0, '#0b0320');
      this.bgGrad.addColorStop(0.55, '#16042b');
      this.bgGrad.addColorStop(1, '#050108');
    }
    g.fillStyle = this.bgGrad;
    g.fillRect(0, 0, W, H);
    const surge = this.surgeOn;
    // horizon glow behind the far end of the highway
    const p = this.beatPulse;
    let gr = g.createRadialGradient(this.cx, this.farY, 10, this.cx, this.farY, Math.max(W, H) * 0.6);
    gr.addColorStop(0, surge ? `rgba(60,230,255,${0.5 + 0.3 * p})` : `rgba(255,60,170,${0.42 + 0.3 * p})`);
    gr.addColorStop(0.35, surge ? 'rgba(20,90,200,0.25)' : 'rgba(120,20,160,0.22)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    // sweeping stage lights
    g.save();
    g.globalCompositeOperation = 'lighter';
    const beams = [
      { x: W * 0.08, c: surge ? '40,220,255' : '255,40,140', ph: 0 },
      { x: W * 0.92, c: surge ? '40,140,255' : '140,60,255', ph: 2.1 },
      { x: W * 0.3, c: surge ? '120,255,255' : '255,150,40', ph: 4.2 },
      { x: W * 0.7, c: surge ? '60,200,255' : '255,60,90', ph: 1.3 },
    ];
    const tt = now / 1000;
    for (const b of beams) {
      const ang = Math.sin(tt * 0.5 + b.ph) * 0.45;
      const len = H * 1.25;
      const spread = 0.13;
      const a = 0.07 + 0.11 * p;
      gr = g.createLinearGradient(b.x, -20, b.x + Math.sin(ang) * len, len);
      gr.addColorStop(0, `rgba(${b.c},${a * 2})`);
      gr.addColorStop(1, `rgba(${b.c},0)`);
      g.fillStyle = gr;
      g.beginPath();
      g.moveTo(b.x, -20);
      g.lineTo(b.x + Math.sin(ang - spread) * len, Math.cos(ang - spread) * len);
      g.lineTo(b.x + Math.sin(ang + spread) * len, Math.cos(ang + spread) * len);
      g.closePath();
      g.fill();
    }
    g.restore();
    // low-meter red haze, miss flash
    const danger = Math.max(0, 0.3 - this.meter) / 0.3;
    if (danger > 0 || this.missFlash > 0.02) {
      const a = Math.min(0.55, danger * 0.35 * (0.7 + 0.3 * Math.sin(now / 120)) + this.missFlash * 0.18);
      gr = g.createRadialGradient(this.cx, H / 2, Math.min(W, H) * 0.3, this.cx, H / 2, Math.max(W, H) * 0.75);
      gr.addColorStop(0, 'rgba(255,0,0,0)');
      gr.addColorStop(1, `rgba(255,0,20,${a})`);
      g.fillStyle = gr;
      g.fillRect(0, 0, W, H);
    }
  }

  drawHighway(g, gt, T, now) {
    const dNear = -0.13;
    const [xl0, y0] = this.proj(dNear, -1);
    const [xr0] = this.proj(dNear, 1);
    const [xl1, y1] = this.proj(1, -1);
    const [xr1] = this.proj(1, 1);
    // body
    const gr = g.createLinearGradient(0, y1, 0, y0);
    gr.addColorStop(0, 'rgba(10,6,22,0.2)');
    gr.addColorStop(0.25, 'rgba(18,12,34,0.92)');
    gr.addColorStop(1, 'rgba(26,18,44,0.97)');
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(xl0, y0); g.lineTo(xl1, y1); g.lineTo(xr1, y1); g.lineTo(xr0, y0); g.closePath(); g.fill();
    // lane tint stripes
    for (let l = 0; l < this.N; l++) {
      const u0 = -1 + 2 * l / this.N, u1 = -1 + 2 * (l + 1) / this.N;
      const [a0, b0] = this.proj(dNear, u0), [a1] = this.proj(dNear, u1);
      const [c0, d0] = this.proj(1, u0), [c1] = this.proj(1, u1);
      const col = this.surgeOn ? SURGE_COL : COLORS[this.colorIdx[l]];
      g.fillStyle = rgba(col, 0.035 + 0.16 * this.flash[l]);
      g.beginPath(); g.moveTo(a0, b0); g.lineTo(c0, d0); g.lineTo(c1, d0); g.lineTo(a1, b0); g.closePath(); g.fill();
    }
    // beat lines (fret wires)
    g.lineCap = 'round';
    for (let i = Math.max(0, this.lastBeatIdx - 1); i < this.beats.length; i++) {
      const d = (this.beats[i] - gt) / T;
      if (d > 1) break;
      if (d < dNear) continue;
      const bar = ((i - this.barPhase) % 4 + 4) % 4 === 0;
      const [xa, ya, s] = this.proj(d, -1);
      const [xb] = this.proj(d, 1);
      const fade = Math.min(1, (1 - d) * 4);
      g.strokeStyle = bar ? `rgba(220,200,255,${0.55 * fade})` : `rgba(160,140,210,${0.22 * fade})`;
      g.lineWidth = (bar ? 3.2 : 1.6) * s;
      g.beginPath(); g.moveTo(xa, ya); g.lineTo(xb, ya); g.stroke();
    }
    // lane dividers
    g.lineWidth = 1;
    for (let l = 1; l < this.N; l++) {
      const u = -1 + 2 * l / this.N;
      const [a, b] = this.proj(dNear, u), [c, d] = this.proj(1, u);
      g.strokeStyle = 'rgba(190,170,255,0.13)';
      g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke();
    }
    // glowing side rails
    const railCol = this.surgeOn ? '56,242,255' : '255,70,190';
    const ra = 0.65 + 0.35 * this.beatPulse;
    for (const side of [-1, 1]) {
      const [a, b] = this.proj(dNear, side * 1.015), [c, d] = this.proj(1, side * 1.015);
      g.strokeStyle = `rgba(${railCol},${0.25 * ra})`;
      g.lineWidth = 14;
      g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke();
      g.strokeStyle = `rgba(${railCol},${0.95 * ra})`;
      g.lineWidth = 3.5;
      g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.8)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke();
    }
    // far-end fade
    const fg = g.createLinearGradient(0, y1, 0, y1 + (y0 - y1) * 0.22);
    fg.addColorStop(0, 'rgba(18,6,40,0.95)');
    fg.addColorStop(1, 'rgba(18,6,40,0)');
    g.fillStyle = fg;
    g.beginPath(); g.moveTo(xl0 - 12, y0); g.lineTo(xl1 - 12, y1 - 2); g.lineTo(xr1 + 12, y1 - 2); g.lineTo(xr0 + 12, y0); g.closePath();
    g.fill();
    // lane hit beams
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let l = 0; l < this.N; l++) {
      const f = this.flash[l];
      if (f < 0.03) continue;
      const u = this.laneU(l), hwU = 1 / this.N;
      const [a0, b0] = this.proj(0, u - hwU * 0.8), [a1] = this.proj(0, u + hwU * 0.8);
      const [c0, d0] = this.proj(0.55, u - hwU * 0.3), [c1] = this.proj(0.55, u + hwU * 0.3);
      const col = this.surgeOn ? SURGE_COL : COLORS[this.colorIdx[l]];
      const bg = g.createLinearGradient(0, b0, 0, d0);
      bg.addColorStop(0, rgba(col, 0.55 * f));
      bg.addColorStop(1, rgba(col, 0));
      g.fillStyle = bg;
      g.beginPath(); g.moveTo(a0, b0); g.lineTo(c0, d0); g.lineTo(c1, d0); g.lineTo(a1, b0); g.closePath(); g.fill();
    }
    g.restore();
    // strike bar
    const [sl, sy] = this.proj(0, -1.02), [sr] = this.proj(0, 1.02);
    g.fillStyle = 'rgba(255,255,255,0.1)';
    g.fillRect(sl, sy - 9, sr - sl, 18);
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.fillRect(sl, sy - 1.5, sr - sl, 3);
  }

  drawNotes(g, gt, T, now) {
    const surge = this.surgeOn;
    const laneWpx = this.hw * 2 / this.N;
    // sustains first (under the gems), far to near
    for (let l = 0; l < this.N; l++) {
      const list = this.lanes[l];
      const u = this.laneU(l);
      const col = surge ? SURGE_COL : COLORS[this.colorIdx[l]];
      for (let i = Math.max(0, this.ptr[l] - 8); i < list.length; i++) {
        const n = list[i];
        if ((n.t - gt) / T > 1) break;
        if (n.len <= 0) continue;
        const end = n.t + n.len;
        if (end < gt - 0.1) continue;
        const d0 = Math.max(n.holding ? 0 : (n.t - gt) / T, -0.12);
        const d1 = Math.min(1, (end - gt) / T);
        if (d1 <= d0) continue;
        const held = n.holding;
        const dead = n.missed || n.dropped;
        const steps = 18;
        g.beginPath();
        const left = [], right = [];
        for (let k = 0; k <= steps; k++) {
          const d = d0 + (d1 - d0) * k / steps;
          const wob = held ? Math.sin(now / 35 + d * 40) * 0.035 : 0;
          const wU = (held ? 0.16 : 0.11) / this.N * 2;
          const [xa, ya] = this.proj(d, u - wU + wob);
          const [xb] = this.proj(d, u + wU + wob);
          left.push([xa, ya]); right.push([xb, ya]);
        }
        g.moveTo(left[0][0], left[0][1]);
        for (const p of left) g.lineTo(p[0], p[1]);
        for (let k = right.length - 1; k >= 0; k--) g.lineTo(right[k][0], right[k][1]);
        g.closePath();
        g.fillStyle = dead ? 'rgba(90,90,105,0.55)' : rgba(col, held ? 0.95 : 0.75);
        g.fill();
        if (held) {
          g.save();
          g.globalCompositeOperation = 'lighter';
          g.fillStyle = rgba(col, 0.35);
          g.fill();
          g.restore();
        }
      }
    }
    // gems: collect visible, draw far to near
    const vis = [];
    for (let l = 0; l < this.N; l++) {
      const list = this.lanes[l];
      for (let i = Math.max(0, this.ptr[l] - 3); i < list.length; i++) {
        const n = list[i];
        const d = (n.t - gt) / T;
        if (d > 1.02) break;
        if (n.hit || d < -0.14) continue;
        vis.push([d, n]);
      }
    }
    vis.sort((a, b) => b[0] - a[0]);
    for (const [d, n] of vis) {
      const [x, y, s] = this.proj(d, this.laneU(n.lane));
      const w = laneWpx * s * 0.86, h = w * 0.6;
      const ci = this.colorIdx[n.lane];
      const spr = surge ? (n.star ? this.surgeStar : this.surgeGem) : (n.star ? this.starGems[ci] : this.gems[ci]);
      const fade = d > 0.85 ? (1.02 - d) / 0.17 : 1;
      g.globalAlpha = n.missed ? 0.35 * fade : fade;
      g.drawImage(spr, x - w / 2, y - h * 0.46, w, h);
      if (n.star && !n.missed) {
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = 0.25 + 0.2 * Math.sin(now / 90);
        g.drawImage(spr, x - w * 0.6, y - h * 0.58, w * 1.2, h * 1.2);
        g.globalCompositeOperation = 'source-over';
      }
    }
    g.globalAlpha = 1;
  }

  drawFrets(g, now) {
    const laneWpx = this.hw * 2 / this.N;
    for (let l = 0; l < this.N; l++) {
      const [x, y] = this.proj(0, this.laneU(l));
      const col = this.surgeOn ? SURGE_COL : COLORS[this.colorIdx[l]];
      const pressed = this.pressed[l] > 0;
      const w = laneWpx * 0.78, h = w * 0.42;
      // ring
      g.lineWidth = Math.max(3, w * 0.07);
      g.strokeStyle = pressed ? '#ffffff' : col;
      g.fillStyle = pressed ? rgba(col, 0.85) : 'rgba(10,8,20,0.75)';
      g.beginPath(); g.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2); g.fill(); g.stroke();
      g.strokeStyle = rgba(col, 0.6);
      g.lineWidth = 2;
      g.beginPath(); g.ellipse(x, y, w * 0.33, h * 0.3, 0, 0, Math.PI * 2); g.stroke();
      if (pressed) {
        g.save(); g.globalCompositeOperation = 'lighter';
        const rg = g.createRadialGradient(x, y, 0, x, y, w * 0.7);
        rg.addColorStop(0, rgba(col, 0.7)); rg.addColorStop(1, rgba(col, 0));
        g.fillStyle = rg; g.fillRect(x - w, y - w, w * 2, w * 2);
        g.restore();
      }
      // flame burst after a hit
      const age = (now - this.flameT[l]) / 1000;
      if (age < 0.22) {
        const k = age / 0.22;
        const fw = w * (0.9 + 0.5 * k), fh = fw * 1.5 * (1 - 0.3 * k);
        g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 - k;
        g.drawImage(this.flame, x - fw / 2, y - fh * 0.85, fw, fh);
        g.restore();
      }
      // touch pad below the strike line
      const padTop = y + h * 0.75, padH = this.H - padTop - 8;
      if (padH > 20) {
        const px = x - laneWpx / 2 + 5, pw = laneWpx - 10;
        const pg = g.createLinearGradient(0, padTop, 0, padTop + padH);
        pg.addColorStop(0, rgba(col, pressed ? 0.5 : 0.16));
        pg.addColorStop(1, rgba(col, pressed ? 0.12 : 0.03));
        g.fillStyle = pg;
        roundRect(g, px, padTop, pw, padH, 14); g.fill();
        g.strokeStyle = rgba(col, pressed ? 0.9 : 0.35);
        g.lineWidth = 1.5;
        roundRect(g, px, padTop, pw, padH, 14); g.stroke();
      }
    }
  }

  drawParticles(g, dt, now) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    const keep = [];
    for (const p of this.parts) {
      p.life += dt;
      if (p.life >= p.max) continue;
      p.vy += 900 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const a = 1 - p.life / p.max;
      g.globalAlpha = a;
      g.fillStyle = p.col;
      g.fillRect(p.x - p.sz / 2, p.y - p.sz / 2, p.sz, p.sz);
      keep.push(p);
    }
    this.parts = keep;
    g.restore();
    // judgement pop-ups
    const pk = [];
    for (const p of this.pops) {
      const age = (now - p.t0) / 1000;
      if (age > 0.55) continue;
      g.globalAlpha = 1 - age / 0.55;
      g.font = `italic 800 ${Math.round(18 + 6 * (1 - age))}px ${FONT}`;
      g.textAlign = 'center';
      g.fillStyle = p.col;
      g.fillText(p.text.toUpperCase(), p.x, p.y - age * 60);
      pk.push(p);
    }
    this.pops = pk.slice(-8);
    g.globalAlpha = 1;
  }

  drawHUD(g, W, H, gt, now) {
    const side = this.cx - this.hw;
    const narrow = this.portrait || side < 150;
    g.textBaseline = 'alphabetic';
    // progress bar
    const prog = Math.max(0, Math.min(1, gt / this.song.duration));
    g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(0, 0, W, 4);
    const pg = g.createLinearGradient(0, 0, W, 0);
    pg.addColorStop(0, '#ff2d8a'); pg.addColorStop(1, '#ffb02e');
    g.fillStyle = pg; g.fillRect(0, 0, W * prog, 4);

    // score + multiplier (left)
    const lx = narrow ? 86 : side / 2, ly = narrow ? 62 : H * 0.36;
    g.textAlign = narrow ? 'left' : 'center';
    const scoreTxt = Math.round(this.score).toLocaleString('en-US');
    let fs = narrow ? 34 : 44;
    g.font = `italic 800 ${fs}px ${FONT}`;
    const maxW = narrow ? 170 : side - 20;
    const tw = g.measureText(scoreTxt).width;
    if (tw > maxW) { fs = Math.floor(fs * maxW / tw); g.font = `italic 800 ${fs}px ${FONT}`; }
    g.fillStyle = '#ffffff';
    g.shadowColor = 'rgba(255,60,170,0.8)'; g.shadowBlur = 16;
    g.fillText(scoreTxt, lx, ly);
    g.shadowBlur = 0;
    g.font = `600 ${narrow ? 13 : 15}px ${FONT}`;
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fillText(t('score').toUpperCase(), lx, ly - (narrow ? 34 : 44));
    // multiplier ring
    const m = this.mult();
    const mx = narrow ? 300 : side / 2, my = narrow ? 48 : H * 0.36 + 80, mr = narrow ? 28 : 40;
    const lvl = Math.min(4, 1 + Math.floor(this.streak / 10));
    const progR = lvl >= 4 ? 1 : (this.streak % 10) / 10;
    g.lineWidth = narrow ? 6 : 8;
    g.strokeStyle = 'rgba(255,255,255,0.12)';
    g.beginPath(); g.arc(mx, my, mr, 0, Math.PI * 2); g.stroke();
    const mcol = this.surgeOn ? SURGE_COL : ['#ffffff', '#ffe02e', '#2bea52', '#ff3dd0'][lvl - 1];
    g.strokeStyle = mcol;
    g.beginPath(); g.arc(mx, my, mr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progR); g.stroke();
    g.fillStyle = mcol;
    g.textAlign = 'center';
    g.font = `italic 900 ${narrow ? 22 : 30}px ${FONT}`;
    g.fillText('×' + m, mx, my + (narrow ? 8 : 11));
    if (!narrow) {
      g.font = `700 20px ${FONT}`;
      g.fillStyle = this.streak >= 10 ? '#ffd23a' : 'rgba(255,255,255,0.7)';
      g.fillText(this.streak + ' ✦', mx, my + mr + 34);
    }

    // rock meter + surge (right)
    const rx = narrow ? W - 150 : this.cx + this.hw + (W - this.cx - this.hw) / 2;
    const ry = narrow ? 52 : H * 0.3;
    const rr = narrow ? 34 : Math.min(62, side * 0.36);
    g.lineWidth = narrow ? 9 : 13;
    const segs = [['#ff2d44', 0, 1 / 3], ['#ffe02e', 1 / 3, 2 / 3], ['#2bea52', 2 / 3, 1]];
    for (const [c, a0, a1] of segs) {
      g.strokeStyle = rgba(c, 0.85);
      g.beginPath(); g.arc(rx, ry, rr, Math.PI + a0 * Math.PI + 0.03, Math.PI + a1 * Math.PI - 0.03); g.stroke();
    }
    const na = Math.PI + this.meter * Math.PI;
    g.strokeStyle = '#ffffff'; g.lineWidth = 3.5;
    g.beginPath(); g.moveTo(rx, ry); g.lineTo(rx + Math.cos(na) * rr * 1.08, ry + Math.sin(na) * rr * 1.08); g.stroke();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(rx, ry, 5, 0, Math.PI * 2); g.fill();

    const b = this.surgeBtn();
    // surge meter: arc around the button
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(56,242,255,0.15)';
    g.beginPath(); g.arc(b.x, b.y, b.r + 8, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = SURGE_COL;
    g.shadowColor = SURGE_COL; g.shadowBlur = this.surge > 0 ? 14 : 0;
    g.beginPath(); g.arc(b.x, b.y, b.r + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * this.surge); g.stroke();
    g.shadowBlur = 0;
    const ready = this.surge >= 0.5 && !this.surgeOn;
    const pulse = ready ? 0.75 + 0.25 * Math.sin(now / 130) : 1;
    const bg = g.createRadialGradient(b.x, b.y - b.r * 0.4, 2, b.x, b.y, b.r);
    bg.addColorStop(0, ready || this.surgeOn ? '#c8fdff' : '#3a3550');
    bg.addColorStop(1, ready || this.surgeOn ? `rgba(19,160,210,${pulse})` : '#1a1628');
    g.fillStyle = bg;
    g.beginPath(); g.arc(b.x, b.y, b.r, 0, Math.PI * 2); g.fill();
    g.fillStyle = ready || this.surgeOn ? '#04202a' : 'rgba(255,255,255,0.35)';
    g.font = `italic 900 ${Math.round(b.r * 0.36)}px ${FONT}`;
    g.textAlign = 'center';
    g.fillText(t('surge'), b.x, b.y + b.r * 0.13);

    // banner (song title at start, streaks, surge)
    if (this.banner) {
      const age = now - this.banner.t0;
      if (age > this.banner.dur) this.banner = null;
      else {
        const a = Math.min(1, age / 150, (this.banner.dur - age) / 300);
        const sc = 1 + 0.25 * Math.max(0, 1 - age / 200);
        g.save();
        g.globalAlpha = a;
        g.translate(this.cx, this.H * (this.portrait ? 0.3 : 0.26));
        g.scale(sc, sc);
        g.textAlign = 'center';
        if (this.banner.big) {
          g.font = `italic 900 ${Math.min(52, W / 16)}px ${FONT}`;
          g.fillStyle = '#ffffff';
          g.shadowColor = 'rgba(255,60,170,0.9)'; g.shadowBlur = 24;
          g.fillText(this.banner.text, 0, 0);
          g.shadowBlur = 0;
          if (this.banner.sub) {
            g.font = `600 ${Math.min(24, W / 34)}px ${FONT}`;
            g.fillStyle = 'rgba(255,220,250,0.85)';
            g.fillText(this.banner.sub, 0, 34);
          }
          const cd = Math.ceil(-gt);
          if (gt < 0 && cd <= 3) {
            g.font = `italic 900 64px ${FONT}`;
            g.fillStyle = '#ffd23a';
            g.fillText(String(cd), 0, 110);
          }
        } else {
          g.font = `italic 900 ${Math.min(46, W / 18)}px ${FONT}`;
          g.fillStyle = this.banner.col || '#fff';
          g.shadowColor = this.banner.col || '#fff'; g.shadowBlur = 20;
          g.fillText(this.banner.text, 0, 0);
        }
        g.restore();
      }
    }
    if (this.surgeFlash > 0.02) {
      g.fillStyle = `rgba(56,242,255,${Math.min(0.35, this.surgeFlash * 0.18)})`;
      g.fillRect(0, 0, W, H);
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
