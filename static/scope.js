/* Music Downloader — the backdrop: one quiet line across the page, like an oscilloscope trace.
   Idle, it breathes. While downloads run it moves faster and taller. While a song plays it draws the song itself (a Web
   Audio analyser on the page's player). A click on the bare background sends out rings, like a sound wave.
   Classic script; the page's animation loop calls scopeFrame(dt, energy, playing) once per frame. */
'use strict';

const SCOPE = { cv: null, g: null, w: 0, h: 0, dpr: 1, t: 0, mix: 0, rings: [], ac: null, an: null, wave: null, freq: null,
  col: '226,86,11', dark: false, still: false };

function scopeColors() {
  const hex = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  SCOPE.col = m ? [m[1], m[2], m[3]].map(h => parseInt(h, 16)).join(',') : '226,86,11';
  SCOPE.dark = !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  SCOPE.still = false;
}
function scopeSize() {
  const d = Math.min(2, window.devicePixelRatio || 1);
  Object.assign(SCOPE, { dpr: d, w: innerWidth, h: innerHeight, still: false });
  SCOPE.cv.width = Math.round(SCOPE.w * d);
  SCOPE.cv.height = Math.round(SCOPE.h * d);
}
function scopeInit() {
  const c = document.createElement('canvas');
  c.className = 'scope';
  c.setAttribute('aria-hidden', 'true');
  document.body.prepend(c);
  SCOPE.cv = c; SCOPE.g = c.getContext('2d');
  scopeColors(); scopeSize();
  addEventListener('resize', scopeSize);
  const mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
  if (mq && mq.addEventListener) mq.addEventListener('change', scopeColors);
  document.addEventListener('pointerdown', e => {      // a click on the bare page, not on a card or a control
    if (e.button === 0 && e.target instanceof Element && e.target.matches('html, body, .wrap, .page, .layout, .side, .top, .brand, .top-r, .foot')) {
      scopeRipple({ x: e.clientX, y: e.clientY });
    }
  });
}
function scopeRipple(at) {
  if (reduceMotion || !SCOPE.cv || !at) return;
  let x = at.x, y = at.y;
  if (at instanceof Element) { const r = at.getBoundingClientRect(); x = r.left + r.width / 2; y = r.top + r.height / 2; }
  SCOPE.rings.push({ x, y, age: 0 });
  if (SCOPE.rings.length > 6) SCOPE.rings.shift();
  if (typeof ensureLoop === 'function') ensureLoop();
}
/* route the page's player through an analyser (once, on the first play: browsers want a click for audio) */
function scopeAttach(audio) {
  if (SCOPE.an) { if (SCOPE.ac.state === 'suspended') SCOPE.ac.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    const ac = new AC(), src = ac.createMediaElementSource(audio), an = ac.createAnalyser();
    an.fftSize = 2048; an.smoothingTimeConstant = 0.7;
    src.connect(an); an.connect(ac.destination);
    Object.assign(SCOPE, { ac, an, wave: new Uint8Array(an.fftSize), freq: new Uint8Array(an.frequencyBinCount) });
    if (ac.state === 'suspended') ac.resume();
  } catch (_) { /* no Web Audio here: the line keeps breathing on its own */ }
}
/* n loudness bands of the playing song, 0…1, low → high (for the header's equalizer) */
function scopeLevels(n) {
  if (!SCOPE.an) return null;
  SCOPE.an.getByteFrequencyData(SCOPE.freq);
  const f = SCOPE.freq, ny = SCOPE.ac.sampleRate / 2, out = [];
  for (let i = 0; i < n; i++) {
    const lo = 50 * Math.pow(160, i / n), hi = 50 * Math.pow(160, (i + 1) / n);      // 50 Hz … 8 kHz, evenly on a log scale
    const a = Math.max(1, Math.floor(lo / ny * f.length)), b = Math.max(a + 1, Math.ceil(hi / ny * f.length));
    let s = 0;
    for (let j = a; j < b; j++) s += f[j];
    out.push(Math.min(1, s / (b - a) / 190));
  }
  return out;
}
/* one frame. energy: 0 idle … ~3 busy; playing: a song is playing. Returns true while rings are still spreading. */
function scopeFrame(dt, energy, playing) {
  const S = SCOPE, g = S.g;
  if (!g) return false;
  if (reduceMotion && S.still) return false;
  S.t += dt * (0.55 + 0.9 * energy);
  S.mix += ((playing && S.an ? 1 : 0) - S.mix) * (1 - Math.exp(-dt * 4));
  const W = S.w, H = S.h, y0 = H * 0.62, amp = 9 + 13 * energy, step = 3;
  let wave = null;
  if (S.mix > 0.002 && S.an) { S.an.getByteTimeDomainData(S.wave); wave = S.wave; }
  g.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.beginPath();
  for (let x = 0; x <= W + step; x += step) {
    const u = Math.min(1, x / W), env = Math.pow(Math.sin(Math.PI * u), 0.65);
    let y = amp * (0.55 * Math.sin(u * 9 + S.t * 1.3) + 0.3 * Math.sin(u * 23 - S.t * 2.1) + 0.15 * Math.sin(u * 51 + S.t * 3.7));
    if (wave) {
      const k = Math.floor(u * (wave.length - 3));
      const v = (wave[k] + wave[k + 1] + wave[k + 2] - 384) / 384;                // a little smoothing
      y = y * (1 - S.mix) + v * H * 0.15 * S.mix;
    }
    if (x) g.lineTo(x, y0 + y * env); else g.moveTo(x, y0 + y * env);
  }
  g.lineJoin = g.lineCap = 'round';
  g.lineWidth = 1.6;
  g.strokeStyle = `rgba(${S.col},${S.dark ? 0.42 : 0.3})`;
  g.shadowColor = `rgba(${S.col},${S.dark ? 0.5 : 0.3})`;
  g.shadowBlur = reduceMotion ? 0 : 10;
  g.stroke();
  g.shadowBlur = 0;
  for (const r of S.rings) {                          // two rings per click, spreading and fading like a sound wave
    r.age += dt;
    const k = Math.min(1, r.age / 1.2), e = 1 - Math.pow(1 - k, 3);
    g.strokeStyle = `rgba(${S.col},${0.34 * (1 - k)})`;
    g.lineWidth = 1.4;
    g.beginPath(); g.arc(r.x, r.y, 10 + e * 170, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(r.x, r.y, 6 + e * 105, 0, Math.PI * 2); g.stroke();
  }
  S.rings = S.rings.filter(r => r.age < 1.2);
  S.still = true;
  return S.rings.length > 0;
}
