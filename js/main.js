import { t, setLang, getLang } from './i18n.js';
import { Player, getSong, isCached, clearCache, unlockAudio, canDownload } from './audio.js';
import { Game } from './game.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const DIFFS = ['easy', 'medium', 'hard', 'expert'];
const DIFF_DOTS = { easy: 1, medium: 2, hard: 3, expert: 4 };

// ---------- settings & saved bests ----------
const defaults = { lang: (navigator.language || '').toLowerCase().startsWith('ru') ? 'ru' : 'en',
  speed: 3, offset: 0, noFail: false, sounds: true, diff: 'easy', song: null };
const settings = Object.assign({}, defaults, JSON.parse(localStorage.getItem('nf.settings') || '{}'));
const saveSettings = () => localStorage.setItem('nf.settings', JSON.stringify(settings));
const bests = JSON.parse(localStorage.getItem('nf.best') || '{}');
const saveBests = () => localStorage.setItem('nf.best', JSON.stringify(bests));


// offline: keep the game itself on the device, and know whether we're the home-screen app
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
const standalone = window.matchMedia('(display-mode: standalone)').matches
  || window.matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
document.body.classList.toggle('standalone', standalone);
// install steps: Share → Add to Home Screen on iPhone/iPad (iPadOS reports itself as a Mac with touch),
// the browser menu → Install app everywhere else
const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
document.body.classList.toggle('apple', apple);
if (!apple) { $('#oc-step1').dataset.t = 'step1o'; $('#oc-step2').dataset.t = 'step2o'; }

// ---------- screens ----------
let current = 'title';
function show(id) {
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  current = id;
  if (id === 'select') { renderSelect(); requestAnimationFrame(scrollToSel); }
  if (id === 'settings') renderSettings();
}
$$('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => el.classList.remove('show'), 2600);
}

function applyLang(l) {
  settings.lang = l; saveSettings(); setLang(l);
  renderOffline();
  $$('.lang-switch button').forEach((b) => b.classList.toggle('on', b.dataset.lang === l));
  if (current === 'select') renderSelect();
  if (current === 'settings') renderSettings();
}
$$('.lang-switch button').forEach((b) => b.addEventListener('click', () => applyLang(b.dataset.lang)));

// first touch anywhere: unlock audio on iOS
const player = new Player();
let unlocked = false;
document.addEventListener('pointerdown', () => {
  if (unlocked) return;
  unlocked = true;
  unlockAudio();
  player.unlock();
}, { capture: true });

// ---------- songs ----------
let index = [];
const charts = {};
const cached = {};
async function loadIndex() {
  index = await (await fetch('charts/index.json', { cache: 'no-cache' })).json();
  await Promise.all(index.map(async (s) => { cached[s.id] = await isCached(s.id); }));
  if (!settings.song || !index.find((s) => s.id === settings.song)) settings.song = index[0].id;
}
async function chart(id) {
  if (!charts[id]) charts[id] = await (await fetch(`charts/${id}.json`, { cache: 'no-cache' })).json();
  return charts[id];
}

function hue(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function art(el, id, title) {
  const h = hue(id);
  el.style.background = `radial-gradient(circle at 30% 25%, hsla(${h + 40},100%,70%,0.9), transparent 45%),
    radial-gradient(circle at 75% 80%, hsla(${h + 180},100%,55%,0.75), transparent 50%),
    repeating-linear-gradient(${(h % 90) + 20}deg, hsla(${h},90%,30%,1) 0 14px, hsla(${h + 20},90%,22%,1) 14px 28px)`;
  el.textContent = '';
  if (el.id === 'd-art') {
    const s = document.createElement('div');
    s.className = 'art-title';
    s.textContent = title;
    Object.assign(s.style, { height: '100%', display: 'flex', alignItems: 'flex-end', padding: '14px 18px', fontWeight: 900,
      fontStyle: 'italic', fontSize: '30px', lineHeight: '1', textShadow: '0 3px 12px rgba(0,0,0,.8)', textTransform: 'uppercase' });
    el.appendChild(s);
  }
}
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const starStr = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

// keep the chosen song visible in the list (it may be far down on a phone)
function scrollToSel() {
  const ul = $('#song-list'), li = ul.querySelector('.song.sel');
  if (!li) return;
  const top = li.offsetTop - ul.offsetTop, bottom = top + li.offsetHeight;
  if (top < ul.scrollTop) ul.scrollTop = top - 8;
  else if (bottom > ul.scrollTop + ul.clientHeight) ul.scrollTop = bottom - ul.clientHeight + 12;
}

function renderSelect() {
  const ul = $('#song-list');
  ul.textContent = '';
  for (const s of index) {
    const li = document.createElement('li');
    li.className = 'song' + (s.id === settings.song ? ' sel' : '');
    li.dataset.id = s.id;
    const a = document.createElement('div'); a.className = 'mini-art'; art(a, s.id);
    const txt = document.createElement('div'); txt.className = 'txt';
    const tt = document.createElement('div'); tt.className = 't'; tt.textContent = s.title;
    const ar = document.createElement('div'); ar.className = 'a'; ar.textContent = s.artist || '—';
    txt.append(tt, ar);
    const st = document.createElement('div'); st.className = 'st';
    const b = bests[s.id] && bests[s.id][settings.diff];
    st.textContent = b ? starStr(b.stars) : '';
    const dl = document.createElement('div'); dl.className = 'dl';
    dl.textContent = dlLabel(s.id);
    li.append(a, txt, st, dl);
    li.addEventListener('click', () => { settings.song = s.id; saveSettings(); renderSelect(); });
    ul.appendChild(li);
  }
  renderDetail();
}

function renderDetail() {
  const s = index.find((x) => x.id === settings.song);
  if (!s) return;
  art($('#d-art'), s.id, s.title);
  $('#d-title').textContent = s.title;
  $('#d-artist').textContent = s.artist || '—';
  $('#d-meta').textContent = `${fmtTime(s.duration)} · ${Math.round(s.bpm)} ${t('bpm')}`;
  const dd = $('#d-diffs');
  dd.textContent = '';
  for (const d of DIFFS) {
    const b = document.createElement('button');
    b.className = 'diff' + (d === settings.diff ? ' on' : '');
    b.append(t(d));
    const sm = document.createElement('small'); sm.textContent = `${s.notes[d]} ${t('notes')}`;
    const dots = document.createElement('div'); dots.className = 'dots';
    const cols = ['var(--g)', 'var(--r)', 'var(--y)', 'var(--b)', 'var(--o)'];
    for (let i = 0; i < 4; i++) {
      const dot = document.createElement('i');
      dot.style.background = i < DIFF_DOTS[d] ? cols[i] : 'rgba(255,255,255,.12)';
      dots.appendChild(dot);
    }
    b.append(sm, dots);
    b.addEventListener('click', () => { settings.diff = d; saveSettings(); renderSelect(); });
    dd.appendChild(b);
  }
  const best = bests[s.id] && bests[s.id][settings.diff];
  const bd = $('#d-best');
  bd.textContent = '';
  if (best) {
    bd.append(`${t('best')}: ${best.score.toLocaleString('en-US')} · ${Math.round(best.acc * 100)}% `);
    const sp = document.createElement('span'); sp.className = 's'; sp.textContent = starStr(best.stars);
    bd.append(sp);
  } else bd.textContent = t('noBest');
  $('#d-error').textContent = dlFailed[s.id] ? (dlFailed[s.id] === 'nolink' ? t('noLink') : t('netError')) : '';
  if (cached[s.id]) setRock(t('rock'));
  else if (dlProgress[s.id] != null) setRock(t('downloading'), dlProgress[s.id]);
  else setRock(t('download'));
}

// ---------- downloads: all songs in the background, one at a time; the button is the retry ----------
const dlProgress = {};   // id -> 0..1 while downloading
const dlFailed = {};     // id -> 'net' | 'nolink' after a failed try
const inflight = {};     // id -> promise
function dlLabel(id) {
  if (cached[id]) return '✓';
  if (dlProgress[id] != null) return `${Math.round(dlProgress[id] * 100)}%`;
  return dlFailed[id] ? '⚠' : '☁';
}
function renderOffline() {
  const n = index.length;
  if (!n) return;
  const a = index.filter((s) => cached[s.id]).length;
  const busyNow = Object.keys(dlProgress).length > 0;
  const partial = Object.values(dlProgress).reduce((x, y) => x + y, 0);
  const fill = (a + partial) / n;
  const msg = a === n ? t('savedAll') : busyNow ? t('saving') : t('savedSome');
  const text = msg.replace(/\{n\}/g, n).replace('{a}', a);
  $('#oc-text').textContent = text;
  $('#oc-fill').style.width = `${Math.round(fill * 100)}%`;
  document.querySelector('.oc-status').classList.toggle('done', a === n);
  $('#ob-text').textContent = text;
  $('#offline-bar').classList.toggle('done', a === n);
}
function showDl(id) {
  renderOffline();
  const el = document.querySelector(`.song[data-id="${id}"] .dl`);
  if (el) el.textContent = dlLabel(id);
  if (id === settings.song && current === 'select') {
    if (cached[id]) setRock(t('rock'));
    else if (dlProgress[id] != null) setRock(t('downloading'), dlProgress[id]);
  }
}
function download(id) {
  if (cached[id]) return Promise.resolve(true);
  if (inflight[id]) return inflight[id];
  delete dlFailed[id];
  dlProgress[id] = 0;
  showDl(id);
  let last = 0;
  inflight[id] = getSong(id, (p) => {
    dlProgress[id] = p;
    const now = performance.now();
    if (now - last > 120 || p === 1) { last = now; showDl(id); }
  }).then(async () => {
    cached[id] = await isCached(id);
    if (!cached[id]) throw Object.assign(new Error('storage'), { code: 'net' });
    return true;
  }).catch((e) => {
    dlFailed[id] = e.code === 'nolink' ? 'nolink' : 'net';
    return false;
  }).finally(() => {
    delete dlProgress[id];
    delete inflight[id];
    showDl(id);
    if (current === 'select' && id === settings.song) renderDetail();
    if (current === 'settings') renderSettings();
  });
  return inflight[id];
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function autoDownload() {
  if (!canDownload()) return;
  const order = [settings.song, ...index.map((s) => s.id).filter((id) => id !== settings.song)];
  for (const id of order) {
    if (cached[id]) continue;
    while (current === 'play') await sleep(1000);   // don't compete with a song being played
    const ok = await download(id);
    if (!ok && dlFailed[id] === 'net') {
      // server unreachable: stop here, try again next time the game opens or on the button
      break;
    }
  }
}

function setRock(label, prog) {
  $('#btn-rock .label').textContent = label;
  $('#btn-rock .progress').style.width = prog != null ? `${Math.round(prog * 100)}%` : '0';
}

let busy = false;
$('#btn-rock').addEventListener('click', async () => {
  if (busy) return;
  const s = index.find((x) => x.id === settings.song);
  if (!s) return;
  player.prime();   // inside the tap, for iOS
  if (!cached[s.id]) {
    if (inflight[s.id]) return;          // already coming: the bar on the button shows it
    $('#d-error').textContent = '';
    const ok = await download(s.id);
    if (ok) { toast('✓ ' + s.title); autoDownload(); }
    return;
  }
  startGame(s.id);
});

// ---------- game ----------
const canvas = $('#game');
const game = new Game(canvas, {
  settings: () => settings,
  onEnd: (r) => showResults(r),
  onFail: () => $('#fail-menu').classList.add('show'),
});
let playing = null;
window.__nf = { game, player };   // debugging handle

async function startGame(id) {
  busy = true;
  show('play');
  $$('.overlay').forEach((o) => o.classList.remove('show'));
  $('#loading').classList.add('show');
  try {
    const [c, blob] = await Promise.all([chart(id), getSong(id)]);
    player.load(blob);
    playing = { id, diff: settings.diff };
    $('#loading').classList.remove('show');
    game.start(c, settings.diff, player);
  } catch (e) {
    $('#loading').classList.remove('show');
    show('select');
    $('#d-error').textContent = e.code === 'nolink' ? t('noLink') : t('netError');
  } finally {
    busy = false;
  }
}

function pauseGame() {
  if (current !== 'play' || !game.running || game.failed) return;
  player.pause();
  $('#pause-menu').classList.add('show');
}
$('#btn-pause').addEventListener('click', pauseGame);
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') pauseGame(); });
$('#btn-resume').addEventListener('click', () => { $('#pause-menu').classList.remove('show'); player.resume(); });
const restart = () => {
  $$('.overlay').forEach((o) => o.classList.remove('show'));
  game.stop(); player.stop(); player.prime();
  game.start(charts[playing.id], playing.diff, player);
};
$('#btn-restart').addEventListener('click', restart);
$('#btn-fail-retry').addEventListener('click', restart);
const quit = () => { $$('.overlay').forEach((o) => o.classList.remove('show')); game.stop(); player.stop(); show('select'); };
$('#btn-quit').addEventListener('click', quit);
$('#btn-fail-quit').addEventListener('click', quit);
$('#btn-fail-continue').addEventListener('click', () => { $('#fail-menu').classList.remove('show'); game.continueNoFail(); });

function showResults(r) {
  const s = index.find((x) => x.id === playing.id);
  const prev = (bests[s.id] || {})[playing.diff];
  const isBest = !r.noFail && (!prev || r.score > prev.score);
  if (isBest) {
    bests[s.id] = bests[s.id] || {};
    bests[s.id][playing.diff] = { score: r.score, stars: r.stars, acc: r.hitPct, fc: r.fc, date: Date.now() };
    saveBests();
  }
  $('#r-song').textContent = `${s.title} · ${t(playing.diff)}`;
  const st = $('#r-stars');
  st.textContent = '';
  for (let i = 0; i < 5; i++) {
    const sp = document.createElement('span');
    sp.textContent = '★';
    if (i < r.stars) { sp.className = 'on'; sp.style.animationDelay = `${0.25 + i * 0.18}s`; }
    st.appendChild(sp);
  }
  $('#r-badge').textContent = [r.fc ? t('fullCombo') : '', isBest ? t('newBest') : ''].filter(Boolean).join(' · ');
  $('#r-score').textContent = r.score.toLocaleString('en-US');
  $('#r-acc').textContent = `${Math.round(r.hitPct * 1000) / 10}%`;
  $('#r-streak').textContent = r.maxStreak;
  for (const k of ['perfect', 'great', 'good', 'miss']) $(`#r-${k}`).textContent = r.counts[k];
  show('results');
}
$('#btn-again').addEventListener('click', () => { player.prime(); startGame(playing.id); });
$('#btn-songs').addEventListener('click', () => show('select'));

// ---------- title ----------
$('#btn-play').addEventListener('click', () => show(localStorage.getItem('nf.helpSeen') ? 'select' : 'help'));
$('#btn-settings').addEventListener('click', () => show('settings'));
// how to play: from the title, and once automatically before the first song list
$('#btn-help').addEventListener('click', () => show('help'));
$('#btn-help-go').addEventListener('click', () => { localStorage.setItem('nf.helpSeen', '1'); show('select'); });

// ---------- settings ----------
function seg(id, value, onPick) {
  $$(`#${id} button`).forEach((b) => {
    b.classList.toggle('on', b.dataset.v === String(value));
    b.onclick = () => { onPick(b.dataset.v); renderSettings(); };
  });
}
async function renderSettings() {
  seg('set-lang', settings.lang, (v) => applyLang(v));
  seg('set-speed', settings.speed, (v) => { settings.speed = +v; saveSettings(); });
  seg('set-nofail', settings.noFail ? 1 : 0, (v) => { settings.noFail = v === '1'; saveSettings(); });
  seg('set-sounds', settings.sounds ? 1 : 0, (v) => { settings.sounds = v === '1'; saveSettings(); });
  $('#set-offset').value = settings.offset;
  $('#offset-val').textContent = `${settings.offset} ${t('ms')}`;
  const n = Object.values(cached).filter(Boolean).length;
  $('#stored').textContent = `${n} / ${index.length}`;
}
$('#set-offset').addEventListener('input', (e) => {
  settings.offset = +e.target.value; saveSettings();
  $('#offset-val').textContent = `${settings.offset} ${t('ms')}`;
});
$('#btn-clear').addEventListener('click', async () => {
  await clearCache();
  for (const k in cached) cached[k] = false;
  renderSettings();
  renderOffline();
  toast(t('cleared'));
});

// ---------- calibration: tap along to 16 clicks played through the same <audio> path ----------
const CAL_BPM = 100, CAL_N = 16, CAL_START = 1.0;
function clickWav() {
  const sr = 22050, dur = CAL_START + CAL_N * 60 / CAL_BPM + 0.6;
  const n = Math.round(sr * dur);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let k = 0; k < CAL_N; k++) {
    const s0 = Math.round((CAL_START + k * 60 / CAL_BPM) * sr);
    for (let i = 0; i < sr * 0.05; i++) {
      const x = Math.sin(2 * Math.PI * (k % 4 === 0 ? 1760 : 1320) * i / sr) * Math.exp(-i / (sr * 0.01)) * 0.8;
      v.setInt16(44 + (s0 + i) * 2, x * 32767, true);
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}
const calPlayer = new Player();
window.__nf.cal = calPlayer;
let calTaps = [], calMeasured = null, calRunning = false;
$('#btn-calib').addEventListener('click', () => {
  show('calib');
  calPlayer.load(clickWav());
  calMeasured = null;
  $('#calib-result').textContent = '';
  $('#btn-calib-use').disabled = true;
  dots(0);
});
function dots(n) {
  const d = $('#calib-dots'); d.textContent = '';
  for (let i = 0; i < CAL_N; i++) { const el = document.createElement('i'); if (i < n) el.className = 'on'; d.appendChild(el); }
  $('#calib-count').textContent = `${n} / ${CAL_N} ${t('taps')}`;
}
$('#btn-calib-start').addEventListener('click', () => {
  calPlayer.prime();
  calTaps = [];
  calRunning = true;
  dots(0);
  $('#calib-result').textContent = '';
  calPlayer.onended = () => finishCal();
  calPlayer.start(0.3);
  (function tick() { if (calRunning) { calPlayer.time(); requestAnimationFrame(tick); } })();
});
$('#calib-pad').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (!calRunning) return;
  const tm = calPlayer.time();
  calTaps.push(tm);
  dots(Math.min(CAL_N, calTaps.length));
  const pad = $('#calib-pad'); pad.classList.add('flash'); setTimeout(() => pad.classList.remove('flash'), 90);
});
function finishCal() {
  calRunning = false;
  calPlayer.stop();
  const errs = [];
  for (const tp of calTaps) {
    const k = Math.round((tp - CAL_START) / (60 / CAL_BPM));
    if (k < 2 || k >= CAL_N) continue;   // skip the first two clicks while finding the beat
    const e = tp - (CAL_START + k * 60 / CAL_BPM);
    if (Math.abs(e) < 0.28) errs.push(e);
  }
  if (errs.length < 5) { $('#calib-result').textContent = '—'; return; }
  errs.sort((a, b) => a - b);
  calMeasured = Math.round(errs[errs.length >> 1] * 1000 / 5) * 5;
  $('#calib-result').textContent = `${t('calibResult')}: ${calMeasured} ${t('ms')}`;
  $('#btn-calib-use').disabled = false;
  $('#btn-calib-start').textContent = t('calibAgain');
}
$('#btn-calib-use').addEventListener('click', () => {
  if (calMeasured == null) return;
  settings.offset = Math.max(-100, Math.min(400, calMeasured));
  saveSettings();
  show('settings');
});

// ---------- boot ----------
setLang(settings.lang);
applyLang(settings.lang);
loadIndex().then(() => {
  renderOffline(); if (current === 'select') renderSelect(); autoDownload();
  index.forEach((x) => chart(x.id).catch(() => {}));   // every chart, so it's on the device for offline play
}).catch(() => toast('charts?'));
