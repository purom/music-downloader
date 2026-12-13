/* Music Downloader — the page: paste a song, album or playlist link → pick a format (or, for music videos, quality /
   codec / container) → downloads. Each download is a row with a waveform that fills as the file comes in; when it lands
   the waveform turns into the song's real one, and the row plays it.
   Classic script after helpers.js, motion.js (the animation library) and scope.js; it uses motion.js's
   rollTo / rollNumbers, addInd / updateInds / glide, gooFly, popAlert / flipAlerts, toast, animateHero and setMotion. */
'use strict';

const BOOT = window.APP_BOOT || {};
const SET = Object.assign({ mode: 'audio', afmt: 'mp3', abr: '320', tags: true, art: true, cut: false, names: 'artist-title',
  quality: 1080, codec: 'auto', container: 'auto', hdr: false, folder: '', cookies: '', extra: '' }, BOOT.settings || {});
const ANIM = { playing: !reduceMotion, last: 0, raf: 0 };
const BG = { cur: 0, vel: 0, goal: 0.4 };             // how lively the backdrop line is: idle, busier with downloads

/* ---------------- the local app (app.py) ---------------- */
let reloading = false;
async function api(path, body) {
  const opt = { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Token': BOOT.token || '' }, cache: 'no-store' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r, j = null;
  try { r = await fetch('/api/' + path, opt); } catch (_) { throw Object.assign(new Error('The app isn’t running.'), { down: true }); }
  try { j = await r.json(); } catch (_) { /* not JSON */ }
  if (r.status === 403 && j && j.reload) reloadWhenUp(false);
  if (!r.ok || !j) throw Object.assign(new Error((j && j.error) || `HTTP ${r.status}`), { status: r.status, hint: j && j.hint, detail: j && j.detail });
  return j;
}
/* a new copy of the app is running (restart after an update): this page's token is stale, so load the page again.
   After an update, first wait for the old copy to go away. */
function reloadWhenUp(waitDown) {
  if (reloading) return;
  reloading = true;
  let down = !waitDown, n = 0;
  const tick = () => fetch('/api/ping', { cache: 'no-store' })
    .then(r => { if (r.ok && (down || n > 14)) location.reload(); else { n++; setTimeout(tick, 600); } })
    .catch(() => { down = true; n++; setTimeout(tick, 600); });
  setTimeout(tick, 500);
}
let saveT = 0;
function saveSettings(patch) {
  Object.assign(SET, patch);
  clearTimeout(saveT);
  saveT = setTimeout(() => api('settings', SET).catch(() => {}), 250);
}
/* motion.js calls these two when the header's Animations switch changes */
function saveMotionPref(on) { saveSettings({ motion: on ? 'on' : 'off' }); }
function setPlaying(on) { ANIM.playing = on; jobsChrome(); ensureLoop(); }

/* ---------------- words & numbers ---------------- */
const BU = ['B', 'KB', 'MB', 'GB', 'TB'];
function bytes(b, dec) {
  if (!(b > 0)) return '—';
  let i = 0;
  while (b >= 1024 && i < 4) { b /= 1024; i++; }
  return `${b.toFixed(dec ?? (i < 2 || b >= 100 ? 0 : 1))} ${BU[i]}`;
}
function bytePair(done, total) {                     // "4.1 / 9.4 MB": both in the total's unit, so only digits roll
  if (!(total > 0)) return done > 0 ? bytes(done) : '';
  let i = 0, t = total;
  while (t >= 1024 && i < 4) { t /= 1024; i++; }
  const k = 1024 ** i, d = i < 2 ? 0 : 1;
  return `${(Math.min(done, total) / k).toFixed(d)} / ${(total / k).toFixed(d)} ${BU[i]}`;
}
const speedTxt = s => s > 0 ? `${bytes(s, s < 1048576 || s >= 100 * 1048576 ? 0 : 1)}/s` : '';
function clock(s) {
  if (!(s >= 0) || !Number.isFinite(s)) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60, p = n => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(x)}` : `${m}:${p(x)}`;
}
const views = n => n > 0 ? `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)} views` : '';
const day = d => /^\d{8}$/.test(d || '') ? new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6)).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = n => String(n).padStart(2, '0');
let LANGS_IN = null;
try { LANGS_IN = new Intl.DisplayNames(['en'], { type: 'language' }); } catch (_) { /* old browser */ }
const langName = c => { if (!c) return 'Default'; try { return (LANGS_IN && LANGS_IN.of(c)) || c; } catch (_) { return c; } };
const cmpVer = (a, b) => { const x = String(a).match(/\d+/g) || [], y = String(b).match(/\d+/g) || []; for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (+x[i] || 0) - (+y[i] || 0); if (d) return d; } return 0; };

/* "Artist - Song (Official Video)" → artist + song: the same reading app.py does, here only for previews */
const JUNK = /\s*[(\[【]\s*(?:official\s+)?(?:(?:music|lyrics?|lyric|hd|4k|uhd)\s+)?(?:video|audio|visuali[sz]er|mv|m\/v|clip|lyrics?|hd|hq|4k)(?:\s+(?:hd|4k))?\s*[)\]】]/gi;
const cleanT = t => String(t || '').replace(JUNK, '').replace(/\s*(?:[|｜]\s*)?\b(?:official\s+)(?:music\s+)?(?:video|audio|mv)\b.*$/i, '').replace(/\s{2,}/g, ' ').replace(/^[\s\-–—|·]+|[\s\-–—|·]+$/g, '');
function guessJS(title, channel) {
  const m = /^\s*(.+?)\s+[-–—]\s+(.+)$/.exec(title || '') || /^\s*(.+?)\s+['"“‘«](.+?)['"”’»]/.exec(title || '');
  return m ? { artist: m[1].trim(), track: cleanT(m[2]) } : { artist: channel || '', track: cleanT(title) || title || '' };
}

const VC = {
  auto: { label: 'Auto', tag: 'best for each video' }, h264: { label: 'H.264', tag: 'any player' },
  vp9: { label: 'VP9', tag: 'smaller' }, av1: { label: 'AV1', tag: 'smallest' }, h265: { label: 'H.265', tag: 'HEVC' },
  vp8: { label: 'VP8', tag: 'old WebM' }, other: { label: 'Other', tag: '' },
};
const vcName = f => (VC[f] || VC.other).label;
const AC = { opus: 'Opus', aac: 'AAC', vorbis: 'Vorbis', mp3: 'MP3', flac: 'FLAC', ac3: 'AC-3', other: 'Audio' };
const AF = {
  mp3: { label: 'MP3', tag: 'plays anywhere' }, m4a: { label: 'M4A', tag: 'AAC · Apple' }, opus: { label: 'Opus', tag: 'small, sharp' },
  flac: { label: 'FLAC', tag: 'lossless box' }, wav: { label: 'WAV', tag: 'uncompressed' }, best: { label: 'Original', tag: 'untouched' },
};
const AF_ORDER = ['mp3', 'm4a', 'opus', 'flac', 'wav', 'best'];
const AF_KBPS = { m4a: 128, opus: 135, flac: 850, wav: 1536, best: 135 };         // for estimates when only durations are known
const CT_HINT = {
  auto: 'Auto keeps the streams as they are: MP4 for H.264 and AV1, WebM for VP9.',
  mp4: 'MP4 plays almost anywhere: TVs, phones, editors, Windows Media Player.',
  mkv: 'MKV takes any mix of codecs. VLC, mpv and Plex play it; some editors don’t.',
  webm: 'WebM is made for browsers: VP9 or AV1 with Opus sound.',
};
const WEBM_OK = f => f === 'vp9' || f === 'av1' || f === 'vp8';
const QGEN = { 2160: '4K · big files', 1440: '2K', 1080: 'Full HD', 720: 'HD', 480: 'SD', 360: 'small' };
const VID_KBPS = { 2160: 14000, 1440: 7000, 1080: 3200, 720: 1900, 480: 950, 360: 600 };

const FLAG = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 18V3"/><path d="M5 3.6h10.2l-2.3 3.7 2.3 3.7H5" fill="currentColor"/></svg>';
const ICON_X = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/></svg>';
const ICON_RETRY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.6v3.1H9.9"/></svg>';
const ICON_FOLDER = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.6H13c.7 0 1.2.5 1.2 1.2v6.2c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"/></svg>';
const ICON_LIST = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M5.5 4h8M5.5 8h8M5.5 12h5"/><circle cx="2.6" cy="4" r=".9" fill="currentColor" stroke="none"/><circle cx="2.6" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="2.6" cy="12" r=".9" fill="currentColor" stroke="none"/></svg>';
const MI = {
  ok: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><path d="M6.8 10.3l2.2 2.2 4.3-4.8"/></svg>',
  warn: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2 17.4 16H2.6z"/><path d="M10 8.2v3.6M10 14.1v.1"/></svg>',
  up: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><path d="M10 13.6V6.6M7 9.4l3-3 3 3"/></svg>',
  folder: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M2.5 5.4c0-.9.7-1.6 1.6-1.6h3.8l1.8 2h6.2c.9 0 1.6.7 1.6 1.6v7.4c0 .9-.7 1.6-1.6 1.6H4.1c-.9 0-1.6-.7-1.6-1.6z"/></svg>',
};
const LOGO_SVG = document.querySelector('.page-t .logo').outerHTML.replace(' id="logo"', '');

/* ---------------- what was read from the link ---------------- */
const V = { info: null, err: null, busy: false, url: '', seq: 0, edit: {}, pl: null };
const SEL = { q: null, lang: null };                 // this video's chosen quality and audio track (saved picks live in SET)
const isList = () => !!(V.info && V.info.kind === 'playlist');
const isOne = () => !!(V.info && V.info.kind !== 'playlist');

function qualities() {
  const m = new Map();
  for (const f of isOne() ? V.info.video : []) {
    if (!f.q) continue;
    const g = m.get(f.q) || { q: f.q, fps: 0, fams: new Set(), hdr: false };
    g.fps = Math.max(g.fps, f.fps || 0); g.fams.add(f.fam); if (f.hdr) g.hdr = true;
    m.set(f.q, g);
  }
  return [...m.values()].sort((a, b) => b.q - a.q);
}
const qName = (q, fps) => q ? `${q}p${fps > 30 ? fps : ''}` : 'Best';
const qTag = q => q >= 4320 ? '8K' : q >= 2160 ? '4K' : q >= 1440 ? '2K' : '';
/* the stream yt-dlp ranks best (formats come sorted, later = better) among those that fit quality, codec and container */
function pickVideo(q, codec, ct) {
  if (!isOne()) return null;
  let c = V.info.video.filter(f => (q == null || f.q === q) && (codec === 'auto' || f.fam === codec) && (ct !== 'webm' || WEBM_OK(f.fam)));
  if (!c.length) return null;
  const solo = c.filter(f => !f.audio); if (solo.length) c = solo;   // video-only + the best audio beats a ready-mixed file
  const dr = c.filter(f => f.hdr === !!SET.hdr); if (dr.length) c = dr;
  return c.reduce((a, b) => (b.order > a.order ? b : a));
}
function langs() {
  const m = new Map();
  for (const a of isOne() ? V.info.audio : []) { const k = a.lang || ''; m.set(k, Math.max(m.has(k) ? m.get(k) : -1e9, a.lpref ?? 0)); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([code, pref]) => ({ code, pref }));
}
function pickAudio(want) {
  if (!isOne() || !V.info.audio.length) return null;
  let c = V.info.audio;
  if (SEL.lang != null) { const l = c.filter(a => (a.lang || '') === SEL.lang); if (l.length) c = l; }
  const nd = c.filter(a => !a.drc); if (nd.length) c = nd;
  if (want) { const w = c.filter(a => a.fam === want); if (w.length) c = w; }
  return c.reduce((a, b) => (b.order > a.order ? b : a));
}
/* saved choices that don't fit this video fall back to Auto (and come back for the next video that has them) */
function eff() {
  let ct = SET.container, codec = SET.codec;
  if (!isOne()) return { ct, codec };
  if (ct === 'webm' && !V.info.video.some(f => (SEL.q == null || f.q === SEL.q) && WEBM_OK(f.fam))) ct = 'auto';
  if (codec !== 'auto' && !pickVideo(SEL.q, codec, ct)) codec = 'auto';
  return { ct, codec };
}
function planAudio(t) {                             // what an audio download in format t makes of this song
  const dur = V.info.duration || 0, a = pickAudio(t === 'm4a' ? 'aac' : t === 'opus' ? 'opus' : null), src = a ? a.fam : 'other';
  const out = t === 'best' ? (src === 'aac' ? 'm4a' : src === 'opus' ? 'opus' : (a && a.ext) || 'audio') : t;
  const re = t === 'best' ? false : t === 'm4a' ? src !== 'aac' : t === 'opus' ? src !== 'opus' : t === 'mp3' ? src !== 'mp3' : true;
  const pcm = ((a && a.asr) || 48000) * ((a && a.ch) || 2) * 2 * dur;
  let size = a && a.size, approx = !a || !a.size || a.approx;
  if (t === 'mp3') { size = +SET.abr * 125 * dur; approx = true; }
  else if (t === 'wav') { size = pcm; approx = true; }
  else if (t === 'flac') { size = pcm * 0.55; approx = true; }
  else if (re) { size = (t === 'opus' ? 160 : 192) * 125 * dur; approx = true; }
  return { mode: 'audio', a, out, re, size: size || null, approx };
}
function planVideo(codecOverride) {                 // the video + audio streams the current choices download, and the container
  const E = eff(), codec = codecOverride || E.codec, v = pickVideo(SEL.q, codec, E.ct);
  if (!v) return null;
  const ct0 = E.ct, a = v.audio ? null : pickAudio(ct0 === 'mp4' || (ct0 === 'auto' && v.ext === 'mp4') ? 'aac' : 'opus');
  const ct = ct0 !== 'auto' ? ct0
    : v.ext === 'mp4' && (!a || a.fam === 'aac') ? 'mp4'
    : v.ext === 'webm' && (!a || a.ext === 'webm') && WEBM_OK(v.fam) ? 'webm' : 'mkv';
  const size = (v.size || 0) + ((a && a.size) || 0);
  return { mode: 'video', v, a, ct, codec, size: size || null, approx: !v.size || v.approx || !!(a && (a.approx || !a.size)) };
}
/* an album / playlist: only the lengths are known before downloading, so sizes are estimates */
const picked = () => isList() ? V.info.entries.filter(e => e.ok && V.pl.sel.has(e.n)) : [];
function planList(t = SET.afmt) {
  const ents = picked(), secs = ents.reduce((s, e) => s + (e.duration || 0), 0);
  if (SET.mode === 'audio') return { mode: 'audio', list: true, n: ents.length, secs, size: (t === 'mp3' ? +SET.abr : AF_KBPS[t]) * 125 * secs || null, approx: true, out: t === 'best' ? 'opus' : t };
  const q = SET.quality && VID_KBPS[SET.quality] ? SET.quality : 1080;
  const ct = SET.container === 'auto' ? (SET.codec === 'vp9' ? 'webm' : 'mp4') : SET.container;
  return { mode: 'video', list: true, n: ents.length, secs, size: (VID_KBPS[q] * (SET.codec === 'h264' ? 1.4 : 1) + 130) * 125 * secs || null, approx: true, ct, q };
}
const plan = () => !V.info ? null : isList() ? planList() : SET.mode === 'audio' ? planAudio(SET.afmt) : planVideo();
const planLabel = P => !P || P.mode === 'audio' ? '' : P.list ? `${P.q}p${SET.codec !== 'auto' ? ` ${vcName(SET.codec)}` : ''}` : `${qName(P.v.q, P.v.fps)}${P.v.hdr ? ' HDR' : ''} ${vcName(P.v.fam)}`;
const planChip = P => P.mode === 'audio'
  ? (SET.afmt === 'mp3' ? `MP3 · ${SET.abr}k` : SET.afmt === 'best' ? `${String(P.out).toUpperCase()} · original` : AF[SET.afmt].label)
  : P.list ? `${planLabel(P)} · ${P.ct.toUpperCase()}` : `${vcName(P.v.fam)} · ${P.ct.toUpperCase()}`;
const outExt = P => !P ? (SET.mode === 'audio' ? (SET.afmt === 'best' ? 'opus' : SET.afmt) : 'mp4') : P.mode === 'audio' ? String(P.out) : P.ct;

/* ---------------- the choices (left card) ---------------- */
/* a row of choice cards with the gliding highlight; the small lines under the labels roll when they change */
function seg(box, name, items, value) {
  if (!box._ind) {
    addInd(box, b => { const i = b.querySelector('input:checked'); return i && i.closest('.seg-opt'); }, 'seg-ind');
    box._ind = box.querySelector('.seg-ind');
  }
  const focused = box.contains(document.activeElement);
  box.innerHTML = items.map(it => `<label class="seg-opt${it.dis ? ' dis' : ''}"${it.title ? ` title="${esc(it.title)}"` : ''}>`
    + `<input type="radio" name="${name}" value="${esc(it.v)}"${String(it.v) === String(value) && !it.dis ? ' checked' : ''}${it.dis ? ' disabled' : ''}>`
    + `<span><b>${it.b}</b><em data-k="${name}:${esc(it.v)}">${esc(it.em)}</em></span></label>`).join('');
  box.appendChild(box._ind);
  if (!box.querySelector('input:checked')) box.classList.remove('has-ind');
  else if (focused) box.querySelector('input:checked').focus({ preventScroll: true });
  rollNumbers(box);
}
/* a toggle group (the mm / in look) with its gliding indicator */
function units(box, attr, value, disabled = {}) {
  if (!box._ind) { addInd(box, 'button[aria-pressed="true"]', 'u-ind'); box._ind = true; }
  box.querySelectorAll(`button[${attr}]`).forEach(b => {
    const v = b.getAttribute(attr);
    b.setAttribute('aria-pressed', String(v === String(value)));
    b.disabled = !!disabled[v]; b.title = disabled[v] || '';
  });
}
function renderOptions() {
  const one = isOne(), list = isList(), E = eff();
  // audio formats
  seg($('a-seg'), 'af', AF_ORDER.map(t => {
    if (!V.info) return { v: t, b: AF[t].label, em: AF[t].tag };
    const P = list ? planList(t) : planAudio(t), size = P.size ? `${P.approx ? '~' : ''}${bytes(P.size)}` : '';
    if (list) return { v: t, b: AF[t].label, em: `${t === 'mp3' ? `${SET.abr}k · ` : t === 'best' ? 'untouched · ' : ''}${size}` };
    const a = P.a;
    return { v: t, b: AF[t].label, em: t === 'best' ? `${a ? `${AC[a.fam] || a.fam}${a.abr ? ` ${a.abr}k` : ''}` : 'audio'} · untouched`
      : t === 'mp3' ? `${SET.abr}k · ${size}` : `${P.re ? 're-encode' : 'as is'} · ${size}` };
  }), SET.afmt);
  $('abr-wrap').hidden = SET.afmt !== 'mp3';
  units($('abr-units'), 'data-abr', SET.abr);
  // music videos: quality
  let qItems;
  if (one) {
    qItems = qualities().map(g => ({ v: g.q, b: `${qName(g.q, g.fps)}${qTag(g.q) ? `<i class="qtag">${qTag(g.q)}</i>` : ''}${g.hdr ? '<i class="qtag hdr">HDR</i>' : ''}`,
      em: ['h264', 'vp9', 'av1', 'h265'].filter(f => g.fams.has(f)).map(vcName).join(' · ') || 'one file' }));
    if (!qItems.length) qItems = [{ v: '', b: 'Best', em: 'what the site offers' }];
  } else {
    qItems = [2160, 1440, 1080, 720, 480, 360].map(q => ({ v: q, b: `${q}p${qTag(q) ? `<i class="qtag">${qTag(q)}</i>` : ''}`, em: list ? `best ≤ ${q}p` : QGEN[q] }));
  }
  seg($('q-seg'), 'q', qItems, one ? (SEL.q ?? '') : SET.quality);
  // music videos: codec
  const codecs = ['auto', 'h264', 'vp9', 'av1'].concat(one && V.info.video.some(f => f.fam === 'h265') ? ['h265'] : []);
  seg($('c-seg'), 'c', codecs.map(c => {
    if (!one) return { v: c, b: VC[c].label, em: VC[c].tag };
    if (c !== 'auto' && E.ct === 'webm' && !WEBM_OK(c)) return { v: c, b: VC[c].label, em: 'not in WebM', dis: true, title: `${VC[c].label} can’t go in a WebM file` };
    const v = pickVideo(SEL.q, c, E.ct);
    if (!v) return { v: c, b: VC[c].label, em: SEL.q ? `not at ${SEL.q}p` : 'not offered', dis: true };
    const P = planVideo(c), size = P && P.size ? `${P.approx ? '~' : ''}${bytes(P.size)}` : '';
    return { v: c, b: VC[c].label, em: c === 'auto' ? `${vcName(v.fam)}${size ? ` · ${size}` : ''}` : `${size}${size ? ' · ' : ''}${VC[c].tag}` };
  }), one ? E.codec : SET.codec);
  // music videos: container
  const ec = one ? E.codec : SET.codec;
  const noWebm = one ? (ec !== 'auto' && !WEBM_OK(ec)) || !V.info.video.some(f => (SEL.q == null || f.q === SEL.q) && WEBM_OK(f.fam)) : ec === 'h264';
  units($('ct-units'), 'data-ct', one ? E.ct : SET.container, noWebm ? { webm: `${ec === 'auto' ? 'This quality' : vcName(ec)} can’t go in WebM` } : {});
  rollTo($('ct-hint'), CT_HINT[one ? E.ct : SET.container]);
  $('hdr-row').hidden = !(SET.mode === 'video' && one && V.info.video.some(f => f.hdr));
  $('o-hdr').checked = !!SET.hdr;
  // audio track (dubbed videos)
  const L = langs();
  $('lang-wrap').hidden = L.length < 2;
  if (L.length >= 2) {
    if (SEL.lang == null || !L.some(l => l.code === SEL.lang)) SEL.lang = L[0].code;
    const orig = L[0].pref > L[1].pref;
    $('lang-chips').innerHTML = L.map((l, i) => `<button type="button" class="chip${l.code === SEL.lang ? ' on' : ''}" data-lang="${esc(l.code)}">${esc(langName(l.code))}${i === 0 && orig ? ' · original' : ''}</button>`).join('');
  }
  // tags & cover
  const P = plan(), artOK = SET.mode === 'audio' ? SET.afmt !== 'wav' : !((P && P.ct) === 'webm' || (!P && E.ct === 'webm'));
  $('o-tags').checked = !!SET.tags;
  $('o-art').checked = SET.art && artOK; $('o-art').disabled = !artOK;
  $('art-text').textContent = SET.mode === 'audio' ? 'Square album art' : 'Thumbnail as the cover';
  $('art-note').textContent = artOK ? '' : SET.mode === 'audio' ? '— WAV files can’t hold one' : '— WebM files can’t hold one';
  $('o-cut').checked = !!SET.cut;
  units($('nm-units'), 'data-nm', SET.names);
  nameExample();
  numberSteps();
  advSummary();
}
function numberSteps() {                             // 1, 2, 3 … over the steps that are showing
  let n = 0;
  document.querySelectorAll('#opts [data-step]').forEach(s => { if (s.offsetParent !== null) rollTo(s.querySelector('.num'), String(++n)); });
}
function nameExample() {                             // what the file will be called, from the current song (or a placeholder)
  const P = plan();
  let artist = 'Artist', track = 'Song title', album = '', n = 0;
  if (isOne()) { artist = V.edit.artist || V.info.tags.artist || 'Unknown artist'; track = V.edit.track || V.info.tags.track || V.info.title; }
  else if (isList()) {
    const e = picked()[0] || V.info.entries[0], g = guessJS(e.title, e.channel);
    artist = g.artist || V.pl.artist || 'Unknown artist'; track = g.track || e.title;
    if (V.pl.album) { album = V.pl.name || V.info.album || 'Playlist'; n = e.n; }
  }
  const lab = SET.mode === 'video' ? planLabel(P) : '';
  const file = `${n ? `${pad2(n)} ` : ''}${SET.names === 'title' ? track : `${artist} - ${track}`}${lab ? ` (${lab})` : ''}.${outExt(P)}`;
  $('name-eg').innerHTML = `${album ? `<b>${esc(album)}/</b>` : ''}${esc(file)}`;
}
function advSummary() {
  const n = (SET.extra.match(/(^|\s)-{1,2}[A-Za-z]/g) || []).length;
  const t = [SET.cookies && `cookies: ${SET.cookies[0].toUpperCase()}${SET.cookies.slice(1)}`, n && `${n} extra option${n > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
  rollTo($('adv-sum'), t);
}

/* ---------------- the song or album (right card) ---------------- */
function renderRes() {
  const res = $('res');
  res._nf = null; res._live = null;                  // numbers of another song never roll into this one's
  if (V.busy) {
    res.innerHTML = '<div class="song"><div class="cover sk-c"></div><div class="smeta"><div class="sk w40"></div><div class="sk w90"></div><div class="sk w60"></div></div></div>'
      + `<div class="loading">${LOGO_SVG}<span>Reading the page…</span></div>`;
    return;
  }
  if (V.err) {
    const e = V.err, cookies = /cookies|signed in|bot/i.test(`${e.hint} ${e.message}`);
    res.innerHTML = `<div class="res-in"><div class="hero bad"><div class="hero-label">Couldn’t read that link</div><div class="hero-title">${esc(e.message)}</div>`
      + (e.hint ? `<p>${esc(e.hint)}</p>` : '')
      + (e.detail ? `<details><summary class="linkbtn">What yt-dlp said</summary><pre class="err-detail">${esc(e.detail)}</pre></details>` : '')
      + `<div class="err-act"><button type="button" class="btn sm" data-retry>Try again</button>${cookies ? '<button type="button" class="btn sm" data-open-adv>Open Advanced</button>' : ''}</div></div></div>`;
    return;
  }
  if (!V.info) {
    res.innerHTML = `<div class="res-empty">${LOGO_SVG}<div><b>Paste a song, an album or a playlist</b>The track, its tags and its size show up here — then one click saves it.</div></div>`;
    return;
  }
  const i = V.info, site = i.site === 'Youtube' || i.site === 'YoutubeTab' ? 'YouTube' : i.site || 'Link';
  const notes = (i.warnings || []).map(w => ['warn', esc(w)]);
  if (isList()) {
    const gone = i.entries.filter(e => !e.ok).length;
    if (gone) notes.push(['info', `${gone} track${gone > 1 ? 's are' : ' is'} private or deleted and can’t be downloaded.`]);
    res.innerHTML = `<div class="res-in"><div class="song"><a class="cover" href="${esc(i.url)}" target="_blank" rel="noopener" title="Open the playlist">`
      + (i.thumbnail ? `<img src="${esc(i.thumbnail)}" alt="" referrerpolicy="no-referrer">` : '') + `<span class="dur">${i.count} tracks</span></a>`
      + `<div class="smeta"><div class="hero-label">${i.album_like ? 'Album' : 'Playlist'} · ${esc(site)}</div><div class="stitle">${esc(i.album_like ? i.album : i.title)}</div>`
      + `<div class="sby">${[esc(i.channel), `${i.count} tracks`, clock(i.duration)].filter(Boolean).join(' · ')}</div>`
      + (i.capped ? '<div class="ssub">Only the first 500 tracks are listed.</div>' : '') + '</div></div>'
      + notesHTML(notes)
      + `<label class="check"><input type="checkbox" id="pl-album"${V.pl.album ? ' checked' : ''}><span>Save as an album <em>— its own folder, numbered tracks, album tags</em></span></label>`
      + `<div class="tagedit" id="pl-tags"${V.pl.album ? '' : ' hidden'}><label><span>Album</span><input id="pl-name" value="${esc(V.pl.name)}" placeholder="${esc(i.album)}" spellcheck="false"></label>`
      + `<label><span>Album artist</span><input id="pl-artist" value="${esc(V.pl.artist)}" placeholder="Various" spellcheck="false"></label></div>`
      + '<div class="tl-wrap"><div class="tl-head"><label><input type="checkbox" class="tick" id="pl-all"> All</label><span class="meta" id="pl-count"></span></div>'
      + `<ol class="tl" id="pl-list">${i.entries.map((e, k) => {
        const g = guessJS(e.title, e.channel);
        return `<li class="${e.ok ? '' : 'gone'}" style="--i:${Math.min(k, 30)}"><label><input type="checkbox" class="tick" data-n="${e.n}"${e.ok && V.pl.sel.has(e.n) ? ' checked' : ''}${e.ok ? '' : ' disabled'}>`
          + `<span class="n">${pad2(e.n)}</span><span class="tt">${esc(e.ok ? g.track : e.title)}${e.ok && g.artist ? `<small>${esc(g.artist)}</small>` : ''}</span><span class="td">${clock(e.duration)}</span></label></li>`;
      }).join('')}</ol></div>`
      + '<div class="sum" id="sum"></div></div>';
    listChrome();
  } else {
    const t = i.tags || {}, live = i.live === 'is_live';
    if (live) notes.unshift(['bad', 'Live right now — download it after the stream ends.']);
    res.innerHTML = `<div class="res-in"><div class="song"><a class="cover" href="${esc(i.url)}" target="_blank" rel="noopener" title="Open the video">`
      + (i.thumbnail ? `<img src="${esc(i.thumbnail)}" alt="" referrerpolicy="no-referrer">` : '')
      + (i.duration ? `<span class="dur">${clock(i.duration)}</span>` : '') + (live ? '<span class="live">LIVE</span>' : '') + '</a>'
      + `<div class="smeta"><div class="hero-label">${esc(site)}${t.from_music ? ' · Music' : ''}</div><div class="stitle" id="s-title"></div><div class="sby" id="s-by"></div>`
      + `<div class="ssub">${[esc(views(i.views)), esc(day(i.date)), !t.from_music && cleanT(i.title) !== t.track ? `“${esc(i.title)}”` : ''].filter(Boolean).join(' · ')}</div></div></div>`
      + (i.playlist_url ? `<button type="button" class="offer" data-open-pl>${ICON_LIST}<span>This song is in a playlist — get the whole list</span></button>` : '')
      + notesHTML(notes)
      + `<div class="tagedit">${[['artist', 'Artist'], ['track', 'Title'], ['album', 'Album'], ['year', 'Year']].map(([k, l]) =>
        `<label><span>${l}${t.from_music && t[k] ? '' : k === 'album' || !t[k] ? '' : ' <i class="guess">· guessed</i>'}</span><input data-tag="${k}" value="${esc(V.edit[k] || '')}" placeholder="${k === 'album' ? 'none' : esc(t[k] || '')}" spellcheck="false"${k === 'year' ? ' inputmode="numeric" maxlength="4"' : ''}></label>`).join('')}</div>`
      + '<div class="sum" id="sum"></div></div>';
    songHead();
  }
  res._shown = 0;                                     // the size counts up from 0 the first time (later changes roll)
  renderSummary();
}
function songHead() {                                 // the big title and "artist · album · year", following the tag fields
  if (!isOne()) return;
  const e = V.edit;
  $('s-title').textContent = e.track || V.info.tags.track || V.info.title;
  $('s-by').textContent = [e.artist || V.info.tags.artist, e.album, e.year].filter(Boolean).join(' · ');
}
function listChrome() {                               // the "All" box and the count under the album's track list
  const ok = V.info.entries.filter(e => e.ok), n = picked().length, all = $('pl-all');
  if (!all) return;
  all.checked = n === ok.length; all.indeterminate = n > 0 && n < ok.length;
  const secs = picked().reduce((s, e) => s + (e.duration || 0), 0);
  rollTo($('pl-count'), `${n} of ${ok.length} · ${clock(secs) || '0:00'}`);
  $('pl-list').querySelectorAll('li').forEach(li => { const c = li.querySelector('input'); li.classList.toggle('off', !!c && !c.disabled && !c.checked); });
}
function renderSummary() {
  const box = $('sum'), res = $('res');
  if (!box) return;
  const P = plan();
  if (!P || (P.mode === 'video' && !P.list && !P.v)) {
    box.innerHTML = '<p class="empty-note">Nothing matches these choices — pick another quality, or Auto.</p>';
    return;
  }
  const [num, unit = ''] = P.size ? bytes(P.size).split(' ') : ['—'];
  const live = isOne() && V.info.live === 'is_live';
  let sub, items, label = 'Download', dest = SET.folder;
  if (P.list) {
    const fmt = P.mode === 'audio' ? (SET.afmt === 'mp3' ? `MP3 ${SET.abr}k` : SET.afmt === 'best' ? 'Original (Opus / AAC)' : AF[SET.afmt].label) : `${planLabel(P)} → ${P.ct.toUpperCase()}`;
    sub = `${P.n} track${P.n === 1 ? '' : 's'} · ${clock(P.secs) || '0:00'} → ${fmt}`;
    if (V.pl.album) dest = `${SET.folder}${/\\/.test(SET.folder) ? '\\' : '/'}${V.pl.name || V.info.album || 'Playlist'}`;
    items = [
      ['Tracks', `${P.n} of ${V.info.entries.filter(e => e.ok).length}`],
      ['Length', clock(P.secs) || '—'],
      ['Format', fmt],
      ['Saved as', V.pl.album ? 'an album, numbered' : 'separate songs'],
    ];
    label = P.n ? `Download ${P.n} track${P.n === 1 ? '' : 's'}` : 'Pick some tracks';
  } else if (P.mode === 'video') {
    const { v, a } = P;
    sub = `${planLabel(P)} + ${a ? AC[a.fam] || a.fam : 'its own sound'} → ${P.ct.toUpperCase()}`;
    items = [
      ['Resolution', v.w && v.h ? `${v.w}×${v.h}` : qName(v.q, v.fps)],
      ['Frame rate', v.fps ? `${v.fps} fps` : '—'],
      ['Video', `${vcName(v.fam)}${v.hdr ? ' HDR' : ''} · ${v.codec}`.slice(0, 34)],
      ['Audio', a ? `${AC[a.fam] || a.fam}${a.abr ? ` · ${a.abr} kbps` : ''}${a.lang && langs().length > 1 ? ` · ${langName(a.lang)}` : ''}` : v.audio ? 'inside the video' : 'none'],
      ['Container', `${P.ct.toUpperCase()}${SET.container !== P.ct ? ' · auto' : ''}`],
      ['Streams', a ? `${v.id} + ${a.id}` : v.id, a ? `${v.id}+${a.id}` : v.id],
    ];
  } else {
    const a = P.a;
    sub = `${a ? `${AC[a.fam] || a.fam}${a.abr ? ` ${a.abr}k` : ''}` : 'Audio'} → ${SET.afmt === 'mp3' ? `MP3 ${SET.abr}k` : String(P.out).toUpperCase()}${P.re ? ', re-encoded' : ', untouched'}`;
    items = [
      ['Source', a ? `${AC[a.fam] || a.fam}${a.abr ? ` · ${a.abr} kbps` : ''}` : 'from the video'],
      ['Output', SET.afmt === 'mp3' ? `MP3 · ${SET.abr} kbps` : `${String(P.out).toUpperCase()}${SET.afmt === 'best' ? ' · original' : ''}`],
      ['Re-encode', P.re ? 'yes' : 'no — bit for bit'],
      ['Length', clock(V.info.duration) || '—'],
      ['Sample rate', a && a.asr ? `${(a.asr / 1000).toFixed(1)} kHz` : '—'],
      ['Stream', a ? a.id : 'best', a ? a.id : undefined],
    ];
  }
  box.innerHTML = `<div class="hero"><div class="hero-label" data-k="hl">${P.approx ? 'Estimated size' : 'File size'}</div>`
    + `<div class="hero-value"><span class="num" data-k="size" data-v="${parseFloat(num) || 0}" data-d="${(num.split('.')[1] || '').length}">${num}</span><small data-k="unit">${unit}</small></div>`
    + `<div class="hero-sub" data-k="sub">${esc(sub)}</div></div>`
    + kvGrid(items.map(([k, val, copy]) => [k, esc(val), copy === undefined ? null : copy]))
    + `<div class="dl"><button type="button" class="btn primary icon" id="dl-btn"${live || (P.list && !P.n) ? ' disabled' : ''}>${ICON_DL}<span data-k="dlb">${esc(label)}</span></button>`
    + `<span class="hint">to <b data-k="dest">${esc(dest)}</b></span></div>`;
  rollNumbers(res);
  animateHero(res);
}

/* ---------------- reading a link ---------------- */
let fetchT = 0;
const looksLikeUrl = s => /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(:\d+)?\/\S*/i.test(s.trim()) || /^[\w-]{11}$/.test(s.trim());
async function analyze(raw) {
  const url = (raw ?? $('url').value).trim();
  const box = $('urlbox');
  if (!url) { box.classList.remove('bump'); void box.offsetWidth; box.classList.add('bump'); $('url').focus(); return; }
  clearTimeout(fetchT);
  const seq = ++V.seq;
  Object.assign(V, { busy: true, err: null, url });
  box.classList.add('busy');
  renderRes();
  try {
    const info = await api('analyze', { url, cookies: SET.cookies, extra: SET.extra });
    if (seq !== V.seq) return;
    Object.assign(V, { info, busy: false });
    if (info.kind === 'playlist') {
      V.pl = { sel: new Set(info.entries.filter(e => e.ok).map(e => e.n)), album: !!info.album_like, name: info.album, artist: info.album_like ? info.channel : '' };
    } else {
      const qs = qualities(), pref = SET.quality || Infinity;
      SEL.q = qs.length ? (qs.find(g => g.q <= pref) || qs[qs.length - 1]).q : null;
      const L = langs(); SEL.lang = L.length ? L[0].code : null;
      V.edit = { artist: info.tags.artist || '', track: info.tags.track || '', album: info.tags.album || '', year: info.tags.year || '' };
    }
  } catch (e) {
    if (seq !== V.seq) return;
    Object.assign(V, { info: null, busy: false, err: e.down ? Object.assign(e, { hint: 'Start it again with Start.bat (or python app.py), then reload this page.' }) : e });
  }
  box.classList.remove('busy');
  renderOptions(); renderRes(); updateInds();
}

/* ---------------- downloads: one row per song ---------------- */
const JOBS = new Map(), PENDING = new Set(), LOCAL = new Set(), ROWS = new WeakMap();
let rowKey = 0, inflight = 0, firstSync = true;
const ACTIVE = ['queued', 'starting', 'downloading', 'processing'];
const jobActive = j => !!j && ACTIVE.includes(j.state);
const allRows = () => [...JOBS.values(), ...PENDING, ...LOCAL];

function makeRow(j) {
  const el = document.createElement('div');
  el.className = 'job';
  el.innerHTML = `<div class="cv">${j.thumb ? `<img src="${esc(j.thumb)}" alt="" referrerpolicy="no-referrer">` : ''}<span class="job-q"></span>`
    + `<button type="button" class="play" data-act="play" aria-label="Play" disabled><span class="i-play">${ICON_PLAY}</span><span class="i-pause">${ICON_PAUSE}</span><span class="eqm" aria-hidden="true"><i></i><i></i><i></i></span></button></div>`
    + '<div class="job-main"><div class="job-top"><b class="job-title"></b><span class="job-by"></span><span class="job-tags"></span>'
    + `<span class="job-pct"><span class="pv"></span><span class="job-ok" aria-hidden="true">${ICON_OK}</span></span></div>`
    + '<canvas class="wave" aria-hidden="true"></canvas>'
    + '<div class="job-sub"><span class="job-phase"><i aria-hidden="true"></i><span class="ph"></span></span><span class="job-size"></span><span class="job-speed"></span><span class="job-eta"></span><span class="job-time"></span><span class="job-hint"></span></div></div>'
    + '<div class="job-act"></div>';
  const R = { id: null, el, data: null, key: ++rowKey, W: null, acts: '', fresh: false };
  ROWS.set(el, R);
  return R;
}
function insertRow(R, fresh, after) {
  const box = $('jobs');
  $('jobs-empty').hidden = true;
  box.insertBefore(R.el, after ? after.nextSibling : box.querySelector('.job'));   // newest on top (an album keeps its order)
  if (fresh && !reduceMotion) { R.el.classList.add('arriving'); setTimeout(() => R.el.classList.remove('arriving'), 700); }
  waveInit(R);
  RO.observe(R.W.cv);
}
function dropRow(R) {
  JOBS.delete(R.id); PENDING.delete(R); LOCAL.delete(R);
  if (PL.R === R) stopPlayer();
  const el = R.el;
  if (R.W) RO.unobserve(R.W.cv);
  R.W = null;
  const done = () => { el.remove(); jobsChrome(); };
  if (reduceMotion || !el.isConnected) { done(); return; }
  const h = el.offsetHeight;
  el.style.pointerEvents = 'none';
  el.animate([{ opacity: 1, transform: 'none', height: `${h}px` },
    { opacity: 0, transform: 'translateX(40px) scale(.97)', height: `${h}px`, offset: 0.45 },
    { opacity: 0, transform: 'translateX(40px) scale(.97)', height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', marginBottom: '-10px' }],
  { duration: 560, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards' }).onfinish = done;
}
/* a value that rolls at most once every 0.9 s, so every roll gets to finish (progress changes several times a second) */
function setVal(el, text, now) {
  if (!el || el._want === text) return;
  el._want = text;
  clearTimeout(el._q);
  const go = () => {
    el._t = performance.now();
    if (!el._want) { clearTimeout(el._rt); el._rolling = false; el.textContent = ''; } else rollTo(el, el._want);
  };
  const wait = now || !el._t ? 0 : 900 - (performance.now() - el._t);
  if (wait <= 0) go(); else el._q = setTimeout(go, wait);
}
function updateRow(R, j) {
  const prev = R.data, el = R.el;
  R.data = j;
  if (j.id && R.id !== j.id) { R.id = j.id; el.dataset.id = j.id; }
  el.dataset.state = j.state;
  const title = j.track || cleanT(j.title) || j.title || '', by = j.artist || '';
  const t = el.querySelector('.job-title'), b = el.querySelector('.job-by');
  if (t.textContent !== title) { t.textContent = title; t.title = j.title || title; }
  if (b.textContent !== by) b.textContent = by;
  el.querySelector('.job-tags').textContent = j.chip || '';
  el.querySelector('.job-q').textContent = j.n ? pad2(j.n) : '';
  setVal(el.querySelector('.pv'), j.state === 'done' ? '' : j.pct != null && !['queued', 'starting'].includes(j.state) ? `${Math.floor(j.pct)}%` : '');
  let phase = j.cancelling ? 'Cancelling…' : j.phase || '';
  if (j.state === 'downloading' && j.frag) phase += ` · part ${j.frag[0]} of ${j.frag[1]}`;
  setVal(el.querySelector('.ph'), phase, true);
  el.querySelector('.ph').title = j.state === 'done' && j.file ? j.file : phase;
  setVal(el.querySelector('.job-size'), j.state === 'done' ? bytes(j.size || j.total)
    : ['downloading', 'processing'].includes(j.state) || (!jobActive(j) && j.done) ? bytePair(j.done, j.total) : '');
  setVal(el.querySelector('.job-speed'), j.state === 'downloading' ? speedTxt(j.speed) : '');
  setVal(el.querySelector('.job-eta'), j.state === 'downloading' && j.eta != null ? `${clock(j.eta)} left` : j.state === 'done' && j.duration ? clock(j.duration) : '');
  el.querySelector('.job-hint').textContent = j.state === 'error' && j.hint ? j.hint : '';
  const pb = el.querySelector('.play');
  pb.disabled = !j.playable;
  pb.setAttribute('aria-label', `Play ${title}`);
  if (R.W) {
    if (j.peaks && !R.W.real) { R.W.target = toM(j.peaks); R.W.real = true; if (!prev && !R.fresh) R.W.cur.set(R.W.target); }   // the song's real waveform
    else if (!R.W.real && j.vid && R.W.seed !== j.vid) { R.W.seed = j.vid; R.W.target = pseudoPeaks(j.vid); }
    if (!prev && !R.fresh) { R.W.fill = j.state === 'done' ? 1 : (j.pct || 0) / 100; R.W.cur.set(R.W.target); }
    R.W.dirty = true;
  }
  renderActs(R, j);
  if (prev && prev.state !== j.state) onState(R, j);
  ensureLoop();
}
function renderActs(R, j) {
  const html = jobActive(j)
    ? `<button type="button" class="job-x" data-act="cancel" title="${j.state === 'processing' ? 'Finishing the file — can’t stop now' : 'Cancel'}" aria-label="Cancel"${j.state === 'processing' || j.cancelling || !R.id ? ' disabled' : ''}>${ICON_X}</button>`
    : (j.state === 'done' ? `<button type="button" class="btn sm" data-act="reveal">${ICON_FOLDER}Show in folder</button>`
      : R.id ? `<button type="button" class="btn sm" data-act="retry">${ICON_RETRY}Retry</button>` : '')
      + `<button type="button" class="job-x" data-act="remove" title="Remove from the list" aria-label="Remove from the list">${ICON_X}</button>`;
  if (R.acts !== html) { R.el.querySelector('.job-act').innerHTML = html; R.acts = html; }
}
function onState(R, j) {
  if (j.state === 'done') {
    R.el.classList.remove('flash'); void R.el.offsetWidth; R.el.classList.add('flash');
    setTimeout(() => R.el.classList.remove('flash'), 1100);
    toast(j.note ? `${j.note}: ${j.name || ''}` : `Saved ${j.name || 'the file'}`);
  } else if (j.state === 'error') {
    const t = j.track || j.title || '';
    showAlert('Download failed', `${t ? `${t.slice(0, 60)}${t.length > 60 ? '…' : ''}: ` : ''}${j.error || 'something went wrong.'}`, j.hint, R.id ? [['Retry', `retry:${R.id}`]] : []);
  }
}
function syncJobs(list) {
  const ids = new Set(list.map(j => j.id));
  for (const R of [...JOBS.values()]) if (!ids.has(R.id)) dropRow(R);
  for (const j of list) {
    let R = JOBS.get(j.id);
    if (!R) {
      if (inflight) continue;                         // probably one being sent right now: its own row takes it
      R = makeRow(j); R.fresh = !firstSync; JOBS.set(j.id, R); insertRow(R, !firstSync);
    }
    updateRow(R, j);
  }
  firstSync = false;
  jobsChrome();
}
function jobsChrome() {
  const all = allRows().map(R => R.data).filter(Boolean), act = all.filter(jobActive), fin = all.filter(j => !jobActive(j));
  $('jobs-empty').hidden = JOBS.size + PENDING.size + LOCAL.size > 0;
  $('clear-btn').hidden = !fin.length;
  const sp = act.reduce((s, j) => s + (j.speed || 0), 0), saved = fin.filter(j => j.state === 'done').length;
  setVal($('dl-meta'), act.length ? `${act.length} running${sp ? ` · ${speedTxt(sp)}` : ''}` : saved ? `${saved} saved` : '');
  document.body.classList.toggle('paused', !ANIM.playing || (!act.length && !playingNow()));   // the logo dances while music comes in
  BG.goal = act.length ? Math.min(3, 1 + 0.6 * Math.log10(1 + sp / 1e5)) : 0.4;
  ensureLoop();
}
async function startDownload() {
  const P = plan(), btn = $('dl-btn');
  if (!P || !V.info || !btn || btn.disabled || (isOne() && V.info.live === 'is_live')) return;
  const base = {
    mode: SET.mode, cookies: SET.cookies, extra: SET.extra, folder: SET.folder, names: SET.names, tags: !!SET.tags, cut: !!SET.cut,
    art: !$('o-art').disabled && !!SET.art, chip: planChip(P), afmt: SET.afmt, abr: SET.abr,
  };
  let body, rows = [];
  if (P.list) {
    const ents = picked();
    if (!ents.length) return;
    body = Object.assign(base, { album_mode: !!V.pl.album, album: V.pl.album ? (V.pl.name || V.info.album) : '', album_artist: V.pl.album ? V.pl.artist : '',
      tracks: ents.map(e => ({ url: e.url, title: e.title, thumb: e.thumb, id: e.id, n: e.n })) });
    if (P.mode === 'video') Object.assign(body, { q: P.q, codec: SET.codec, container: P.ct, label: planLabel(P) });
    let after = null;
    for (const e of ents) {                           // track 1 on top, the album in order below it
      const R = makeRow({ title: e.title, thumb: e.thumb });
      R.fresh = true; PENDING.add(R); insertRow(R, true, after); after = R.el;
      updateRow(R, { state: 'queued', phase: 'Handing it to the app…', pct: 0, title: e.title, vid: e.id, chip: base.chip, n: V.pl.album ? e.n : null,
        track: guessJS(e.title, e.channel).track, artist: guessJS(e.title, e.channel).artist });
      rows.push(R);
    }
  } else {
    const i = V.info;
    body = Object.assign(base, { url: i.url || V.url, title: i.title, thumbnail: i.thumbnail, vid: i.id,
      artist: V.edit.artist, track: V.edit.track, album: V.edit.album, year: V.edit.year });
    if (P.mode === 'video') {
      Object.assign(body, { video_id: P.v.id, audio_id: P.a ? P.a.id : '', q: P.v.q || null, codec: P.v.fam, container: P.ct, label: planLabel(P),
        expect: [{ id: P.v.id, kind: 'video', size: P.v.size }].concat(P.a ? [{ id: P.a.id, kind: 'audio', size: P.a.size }] : []) });
    } else {
      Object.assign(body, { audio_id: P.a ? P.a.id : '', expect: P.a ? [{ id: P.a.id, kind: 'audio', size: P.a.size }] : [] });
    }
    const R = makeRow({ title: i.title, thumb: i.thumbnail });
    R.fresh = true; PENDING.add(R); insertRow(R, true);
    updateRow(R, { state: 'queued', phase: 'Handing it to the app…', pct: 0, title: i.title, vid: i.id, chip: base.chip,
      track: V.edit.track || i.tags.track, artist: V.edit.artist || i.tags.artist });
    rows = [R];
  }
  btn.disabled = true;
  setTimeout(() => { if (btn.isConnected) btn.disabled = false; }, 800);   // one click, one download
  gooFly(btn, rows[0].el, () => {});                 // a drop of the button flows down into its new row
  inflight++;
  try {
    const r = await api('download', body), got = r.jobs || [r.job];
    rows.forEach((R, k) => { PENDING.delete(R); if (got[k]) { JOBS.set(got[k].id, R); updateRow(R, got[k]); } else dropRow(R); });
  } catch (e) {
    rows.forEach(R => { PENDING.delete(R); LOCAL.add(R); updateRow(R, Object.assign({}, R.data, { state: 'error', phase: e.message, error: e.message, hint: e.hint })); });
  } finally {
    inflight--;
    jobsChrome();
    poll();
  }
}

/* ---- the waveform: bars that fill with colour as the file comes in and dance with the download's speed; when the
   file lands they glide into the song's real loudness, and then show how far it has played (click to seek) ---- */
const WV = { bar: 2.5, gap: 1.6, M: 200 };
const COL = {};
function cssColor(name, a = 1) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const m = v.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : v;
}
function waveColors() {
  Object.assign(COL, { fill: cssColor('--accent'), soft: cssColor('--accent', 0.3), hover: cssColor('--accent', 0.6), dim: cssColor('--ink-3', 0.32),
    bad: cssColor('--bad'), mute: cssColor('--ink-3', 0.7), ink: cssColor('--ink', 0.55) });
  allRows().forEach(R => { if (R.W) R.W.dirty = true; });
  ensureLoop();
}
function hashStr(s) { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; }
function rng(seed) {                                 // mulberry32: the same song always gets the same stand-in waveform
  let a = seed >>> 0;
  return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function pseudoPeaks(seed) {                         // a believable song shape until the real one arrives
  const r = rng(hashStr(seed || 'song')), M = WV.M, a = new Float32Array(M), p1 = r() * 6, p2 = r() * 6, parts = 3 + Math.floor(r() * 4);
  for (let i = 0; i < M; i++) {
    const x = i / (M - 1), env = Math.min(1, x / 0.05) * Math.min(1, (1 - x) / 0.07);
    a[i] = Math.max(0.08, env * (0.62 + 0.22 * Math.sin(x * Math.PI * parts + p1) + 0.1 * Math.sin(x * 37 + p2)) * (0.65 + 0.35 * r()));
  }
  for (let k = 0; k < 2; k++) for (let i = 1; i < M - 1; i++) a[i] = (a[i - 1] + 2 * a[i] + a[i + 1]) / 4;
  return a;
}
function toM(peaks) {                                // any length → the waveform's fixed resolution
  const M = WV.M, a = new Float32Array(M), n = peaks.length;
  for (let i = 0; i < M; i++) {
    const p = i / (M - 1) * (n - 1), i0 = Math.floor(p), t = p - i0;
    a[i] = Math.max(0.04, peaks[i0] * (1 - t) + peaks[Math.min(n - 1, i0 + 1)] * t);
  }
  return a;
}
function waveInit(R) {
  const cv = R.el.querySelector('.wave'), seed = (R.data && R.data.vid) || `row${R.key}`, r = rng(hashStr(seed + '/dance'));
  const W = R.W = { cv, g: cv.getContext('2d'), w: 0, h: 0, dpr: 1, n: 0, seed, target: pseudoPeaks(seed), cur: new Float32Array(WV.M),
    real: false, fill: 0, scale: 0.3, dance: 0, hover: null, dirty: true, ph: new Float32Array(WV.M), sp: new Float32Array(WV.M) };
  for (let i = 0; i < WV.M; i++) { W.ph[i] = r() * 6.283; W.sp[i] = 5 + r() * 7; W.cur[i] = W.target[i] * 0.15; }
  waveSize(R);
}
function waveSize(R) {
  const W = R.W, b = W.cv.getBoundingClientRect();
  W.dpr = Math.min(2, window.devicePixelRatio || 1); W.w = b.width; W.h = b.height;
  W.cv.width = Math.max(1, Math.round(W.w * W.dpr)); W.cv.height = Math.max(1, Math.round(W.h * W.dpr));
  W.n = Math.max(8, Math.floor((W.w + WV.gap) / (WV.bar + WV.gap)));
  W.dirty = true;
}
function waveTick(R, dt, now) {                      // ease toward the targets; draw if anything moved; true while still moving
  const W = R.W, j = R.data || {};
  if (!W || !W.w) return false;
  const k = reduceMotion ? 1 : 1 - Math.exp(-dt * 7);
  const fillT = j.state === 'done' || j.state === 'processing' ? 1 : j.pct != null ? j.pct / 100 : W.fill;
  const scaleT = { queued: 0.35, starting: 0.5, cancelled: 0.6 }[j.state] ?? 1;
  const danceT = !ANIM.playing ? 0 : j.state === 'downloading' ? Math.min(0.6, 0.22 + 0.14 * Math.log10(1 + (j.speed || 0) / 1e5))
    : j.state === 'processing' || j.state === 'starting' ? 0.12 : 0;
  let moving = W.dirty || (PL.R === R && !PL.el.paused);
  const f0 = W.fill, s0 = W.scale;
  W.fill += (fillT - W.fill) * (reduceMotion ? 1 : 1 - Math.exp(-dt * 5));
  W.scale += (scaleT - W.scale) * k;
  W.dance += (danceT - W.dance) * k;
  if (Math.abs(W.fill - f0) > 1e-4 || Math.abs(W.scale - s0) > 1e-4 || W.dance > 0.003) moving = true;
  for (let i = 0; i < WV.M; i++) {
    const d = W.target[i] - W.cur[i];
    if (Math.abs(d) > 0.002) { W.cur[i] += d * k; moving = true; } else W.cur[i] = W.target[i];
  }
  if (moving) waveDraw(R, now);
  return moving;
}
function waveDraw(R, now) {
  const W = R.W, g = W.g, j = R.data || {}, n = W.n, bw = WV.bar, step = WV.bar + WV.gap, H = W.h, mid = H / 2;
  g.setTransform(W.dpr, 0, 0, W.dpr, 0, 0);
  g.clearRect(0, 0, W.w, H);
  const el = PL.el, cur = PL.R === R;
  let f = W.fill, base = COL.dim, fill = COL.fill;
  if (j.state === 'done') { base = COL.soft; f = cur && el.duration > 0 ? el.currentTime / el.duration : 1; }
  else if (j.state === 'error') fill = COL.bad;
  else if (j.state === 'cancelled') fill = COL.mute;
  const hs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = (n > 1 ? i / (n - 1) : 0) * (WV.M - 1), i0 = Math.floor(p), t = p - i0;
    let v = W.cur[i0] * (1 - t) + W.cur[Math.min(WV.M - 1, i0 + 1)] * t;
    if (W.dance > 0.003) v *= 1 - W.dance * (0.5 + 0.5 * Math.sin(now * W.sp[i0] + W.ph[i0]));
    hs[i] = Math.max(1.5, v * W.scale * (H - 2));
  }
  const bars = (color, x0, x1) => {
    if (x1 <= x0) return;
    g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, H); g.clip();
    g.fillStyle = color; g.beginPath();
    for (let i = 0; i < n; i++) {
      const x = i * step, h = hs[i];
      if (x + bw < x0 || x > x1) continue;
      if (g.roundRect) g.roundRect(x, mid - h / 2, bw, h, bw / 2); else g.rect(x, mid - h / 2, bw, h);
    }
    g.fill(); g.restore();
  };
  const fx = f * W.w;
  bars(base, fx, W.w);
  bars(fill, 0, fx);
  if (W.hover != null && j.state === 'done') {       // where a click would jump to
    const hx = W.hover * W.w;
    bars(COL.hover, Math.min(hx, fx), Math.max(hx, fx));
    g.fillStyle = COL.ink; g.fillRect(Math.round(hx) - 0.5, 2, 1, H - 4);
  }
  W.dirty = false;
}
const RO = new ResizeObserver(list => {
  for (const en of list) {
    const R = ROWS.get(en.target.closest('.job'));
    if (R && R.W && Math.abs(en.contentRect.width - R.W.w) > 0.5) { waveSize(R); ensureLoop(); }
  }
});

/* ---------------- the player: one <audio> for the page, fed by the app; the backdrop line and the logo follow it ---------------- */
const PL = { el: $('player'), R: null };
const playingNow = () => !!(PL.R && !PL.el.paused && !PL.el.ended);
function playRow(R, frac) {
  const el = PL.el;
  if (!R || !R.data || !R.data.playable || !R.id) return;
  scopeAttach(el);                                    // inside the click, so the browser lets the sound start
  if (PL.R !== R) {
    if (PL.R) { PL.R.el.classList.remove('now', 'playing'); PL.R.el.querySelector('.job-time').textContent = ''; if (PL.R.W) PL.R.W.dirty = true; }
    PL.R = R;
    R.el.classList.add('now');
    el.dataset.at = frac != null ? String(frac) : '';
    el.src = `/api/jobs/${R.id}/file?t=${encodeURIComponent(BOOT.token || '')}`;
  } else if (frac != null && el.duration > 0) {
    el.currentTime = frac * el.duration;
    if (!el.paused) { R.W.dirty = true; return; }
  } else if (!el.paused) { el.pause(); return; }
  el.play().catch(err => { if (err && err.name !== 'AbortError') toast('This file won’t play in the browser — Show in folder opens it.'); });
}
function stopPlayer() {
  const el = PL.el, R = PL.R;
  PL.R = null;
  if (R) { R.el.classList.remove('now', 'playing'); R.el.querySelector('.job-time').textContent = ''; if (R.W) R.W.dirty = true; }
  el.pause(); el.removeAttribute('src'); el.load();
  jobsChrome();
}
function nextRow(R) {                                 // the next song down the list that can play (an album plays on)
  for (let e = R.el.nextElementSibling; e; e = e.nextElementSibling) { const n = ROWS.get(e); if (n && n.data && n.data.playable) return n; }
  return null;
}
PL.el.addEventListener('loadedmetadata', () => {
  const at = parseFloat(PL.el.dataset.at);
  if (at >= 0 && at < 1) PL.el.currentTime = at * PL.el.duration;
  PL.el.dataset.at = '';
});
PL.el.addEventListener('play', () => { if (PL.R) PL.R.el.classList.add('playing'); jobsChrome(); ensureLoop(); });
PL.el.addEventListener('pause', () => { if (PL.R) { PL.R.el.classList.remove('playing'); if (PL.R.W) PL.R.W.dirty = true; } jobsChrome(); ensureLoop(); });
PL.el.addEventListener('ended', () => { const n = PL.R && nextRow(PL.R); if (n) playRow(n); else stopPlayer(); });
PL.el.addEventListener('error', () => { if (PL.R && PL.el.getAttribute('src')) { toast('This file won’t play in the browser — Show in folder opens it.'); stopPlayer(); } });
function logoTick() {                                 // the header equalizer moves to the song while one plays
  const logo = $('logo'), lv = playingNow() && ANIM.playing ? scopeLevels(5) : null;
  logo.classList.toggle('live', !!lv);
  logo.querySelectorAll('.eb').forEach((b, i) => { b.style.transform = lv ? `scaleY(${(0.22 + 0.78 * lv[i]).toFixed(3)})` : ''; });
  if (PL.R) {
    const t = PL.R.el.querySelector('.job-time'), el = PL.el;
    const txt = el.duration > 0 ? `${clock(el.currentTime)} / ${clock(el.duration)}` : '';
    if (t.textContent !== txt) t.textContent = txt;
  }
}

/* ---------------- one loop for everything that moves: waveforms, the backdrop line, the logo ---------------- */
function spring(o, goal, dt) {                        // the speed spring: critically damped, no overshoot
  const K = 26, Dm = 2 * Math.sqrt(K);
  o.vel += (K * (goal - o.cur) - Dm * o.vel) * dt;
  o.cur = Math.max(0, o.cur + o.vel * dt);
  if (Math.abs(goal - o.cur) < 0.002 * Math.max(1, goal) && Math.abs(o.vel) < 0.02) { o.cur = goal; o.vel = 0; }
}
function frame(ts) {
  const dt = ANIM.last ? Math.min(0.05, (ts - ANIM.last) / 1000) : 0, now = ts / 1000;
  ANIM.last = ts;
  let more = false;
  for (const R of allRows()) if (R.W && waveTick(R, dt, now)) more = true;
  logoTick();
  if (playingNow()) more = true;
  spring(BG, ANIM.playing ? BG.goal : 0, dt);
  if (scopeFrame(dt, BG.cur, playingNow() && ANIM.playing)) more = true;
  if (!reduceMotion && ANIM.playing) more = true;    // the backdrop line breathes
  ANIM.raf = more ? requestAnimationFrame(frame) : 0;
  if (!ANIM.raf) ANIM.last = 0;
}
function ensureLoop() { if (!ANIM.raf) { ANIM.last = 0; ANIM.raf = requestAnimationFrame(frame); } }

/* ---- polling the app for the downloads' progress ---- */
let pollT = 0, downAlert = null;
async function poll() {
  clearTimeout(pollT);
  let next = 2500;
  try {
    const r = await api('jobs');
    syncJobs(r.jobs);
    if (downAlert) { if (downAlert.isConnected) popAlert(downAlert); downAlert = null; loadStatus(); }
    if (r.jobs.some(jobActive) || PENDING.size) next = 400;
  } catch (e) {
    if (e.down && !reloading && !downAlert) {
      const b = $('api-badge');
      b.dataset.state = 'down'; rollTo(b.querySelector('span'), 'App stopped');
      downAlert = showAlert('The app stopped', 'Its window was closed (or it crashed). Start it again with Start.bat — this page reconnects by itself.', '');
    }
    next = 2000;
  }
  pollT = setTimeout(poll, next);
}

/* ---------------- warnings in the corner (the alert stack: flag wave in, balloon pop out) ---------------- */
function showAlert(title, msg, hint, acts = []) {
  const box = $('alerts'), tops = alertTops(), el = document.createElement('div');
  el.className = 'alert'; el.setAttribute('role', 'alert');
  el.innerHTML = `<span class="alert-flag">${FLAG}</span><div class="alert-b"><div class="alert-t"></div><div class="alert-m"></div>${acts.length ? '<div class="alert-a"></div>' : ''}</div>`
    + '<button type="button" class="consent-x" data-dismiss aria-label="Dismiss">×</button>';
  el.querySelector('.alert-t').textContent = title;
  el.querySelector('.alert-m').textContent = hint ? `${msg} ${hint}` : msg;
  if (acts.length) el.querySelector('.alert-a').innerHTML = acts.map(([l, a]) => `<button type="button" class="btn sm" data-alert-act="${esc(a)}">${esc(l)}</button>`).join(' ');
  box.prepend(el);
  flipAlerts(tops);
  const live = box.querySelectorAll('.alert:not(.popping)');
  if (live.length > 4) popAlert(live[live.length - 1]);
  return el;
}

/* ---------------- the status badge: what's installed, and updating yt-dlp ---------------- */
let STATUS = null, UPDATING = false;
async function loadStatus(refresh) {
  try { STATUS = await api(refresh ? 'status/refresh' : 'status', refresh ? {} : undefined); renderStatus(); } catch (_) { /* poll() reports a stopped app */ }
}
function renderStatus() {
  const s = STATUS;
  if (!s) return;
  const js = (s.js || []).find(r => r.ok), ff = s.ffmpeg, newer = s.latest && cmpVer(s.latest, s.ytdlp) > 0;
  const miss = [!ff && 'ffmpeg', !js && 'a JS runtime'].filter(Boolean), b = $('api-badge');
  b.dataset.state = UPDATING ? 'wait' : miss.length ? 'down' : 'live';
  rollTo(b.querySelector('span'), UPDATING ? 'Updating yt-dlp…' : miss.length ? `Needs ${miss.join(' + ')}` : newer ? `yt-dlp ${s.ytdlp} · update` : `yt-dlp ${s.ytdlp}`);
  const item = (act, icon, cls, title, small) => `<button type="button" role="menuitem" data-st="${act}"><span class="mi ${cls}">${icon}</span><span><b>${title}</b><small>${small}</small></span></button>`;
  const old = (s.js || []).find(r => !r.ok);
  $('status-pop').innerHTML =
    item('update', newer ? MI.up : MI.ok, newer ? '' : 'ok', `yt-dlp ${esc(s.ytdlp)}`, UPDATING ? 'Updating…' : newer ? `Update to ${esc(s.latest)} — YouTube changes often` : s.latest ? 'Up to date · click to reinstall' : 'Click to update when downloads start failing')
    + item('ffmpeg', ff ? MI.ok : MI.warn, ff ? 'ok' : 'bad', ff ? `ffmpeg ${esc(ff.version)}` : 'ffmpeg is missing',
      ff ? `From ${esc(ff.from)} · converts, tags, adds covers` : 'Run Start.bat again (it installs one), or click to copy an install command')
    + item('js', js ? MI.ok : MI.warn, js ? 'ok' : 'bad', js ? `${esc(js.label)} ${esc(js.version)}` : 'No JavaScript runtime',
      js ? 'Solves YouTube’s stream challenges' : old ? `${esc(old.label)} ${esc(old.version)} is too old (needs ${esc(old.min)}+) · click for Deno` : 'Most YouTube formats need it · click to copy the Deno install command')
    + item('folder', MI.folder, '', 'Open the music folder', esc(SET.folder))
    + `<p class="menu-note">App ${esc(s.app)} · Python ${esc(s.python)}${s.ejs ? '' : ' · challenge solver fetched from GitHub'}</p>`;
}
function toggleMenu(open) {
  const pop = $('status-pop'), b = $('api-badge'), on = open ?? pop.hidden;
  if (pop.hidden === !on) return;
  pop.hidden = !on; b.setAttribute('aria-expanded', String(on));
  if (on) renderStatus();
}
async function copyCmd(cmd) {
  const ok = await copyText(cmd);
  toast(ok ? `Copied “${cmd}” — run it in a terminal, then restart the app.` : `Run in a terminal: ${cmd}`);
}
async function updateYtdlp() {
  if (UPDATING) return;
  if (allRows().some(R => jobActive(R.data))) { toast('Wait until the downloads finish, then update.'); return; }
  UPDATING = true; renderStatus();
  toast('Updating yt-dlp — this can take a minute…');
  try {
    const r = await api('update', {});
    if (r.restart) { toast(`yt-dlp ${r.version} installed — restarting the app…`); reloadWhenUp(true); return; }
    toast(`yt-dlp ${r.version} is already the newest.`);
    loadStatus(true);
  } catch (e) {
    showAlert('Update failed', e.message, e.hint || '');
  } finally {
    UPDATING = false; renderStatus();
  }
}

/* copy buttons: icon buttons flash a check */
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (_) { /* blocked */ }
    ta.remove(); return ok;
  }
}

/* ---------------- audio ⇄ music video: the header tabs, with the sliding panels and a ripple ---------------- */
let modeSwap = null;
function moveTabInd() {
  const box = $('mode-tabs'), ind = box.querySelector('.tab-ind'), t = box.querySelector('.tab[aria-selected="true"]');
  if (!t || !t.offsetWidth) return;
  glide(ind, t.offsetLeft, 0, t.offsetWidth);
  if (!box.classList.contains('has-ind')) { box.classList.add('has-ind'); requestAnimationFrame(() => requestAnimationFrame(() => ind.classList.add('ready'))); }
}
function movePageInd() {
  const nav = document.querySelector('.pages'), ind = nav.querySelector('.page-ind'), t = nav.querySelector('.page-t');
  if (!t.offsetWidth) return;
  glide(ind, t.offsetLeft + 2, t.offsetTop + t.offsetHeight - 3, t.offsetWidth - 12);
  if (!nav.classList.contains('has-ind')) { nav.classList.add('has-ind'); requestAnimationFrame(() => requestAnimationFrame(() => ind.classList.add('ready'))); }
}
function setMode(mode, instant) {
  if (mode !== 'video' && mode !== 'audio') return;
  const changed = mode !== SET.mode;
  if (changed) saveSettings({ mode });
  document.querySelectorAll('#mode-tabs .tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.mode === mode)));
  moveTabInd();
  if (modeSwap) { clearTimeout(modeSwap.t); modeSwap.show(); }
  const cur = document.querySelector('.opt-panel:not([hidden])'), next = document.querySelector(`.opt-panel[data-panel="${mode}"]`), dir = mode === 'video' ? 1 : -1;
  const show = () => {
    modeSwap = null;
    document.querySelectorAll('.opt-panel').forEach(p => { p.classList.remove('leave'); p.hidden = p !== next; });
    if (changed && !instant && !reduceMotion) {
      next.style.setProperty('--dx', `${dir * 28}px`); next.style.setProperty('--dy', '0px');
      next.classList.remove('enter'); void next.offsetWidth; next.classList.add('enter');
      clearTimeout(next._et); next._et = setTimeout(() => next.classList.remove('enter'), 900);
      $('res')._fresh = true;                          // the summary rows cascade in, as after a new result
    }
    renderOptions(); renderSummary(); updateInds();
  };
  if (!changed || instant || reduceMotion || cur === next) { show(); return; }
  scopeRipple(document.querySelector(`#mode-tabs .tab[data-mode="${mode}"]`));
  cur.style.setProperty('--lx', `${-dir * 24}px`);
  cur.classList.add('leave');
  modeSwap = { show, t: setTimeout(show, 160) };
}

/* ---------------- wiring ---------------- */
const changed = () => { renderOptions(); renderSummary(); updateInds(); };
document.querySelectorAll('#mode-tabs .tab').forEach(t => t.addEventListener('click', () => setMode(t.dataset.mode)));
$('a-seg').addEventListener('change', e => { saveSettings({ afmt: e.target.value }); changed(); });
$('abr-units').addEventListener('click', e => { const b = e.target.closest('button[data-abr]'); if (b) { saveSettings({ abr: b.dataset.abr }); changed(); } });
$('q-seg').addEventListener('change', e => {
  const q = e.target.value === '' ? null : +e.target.value;
  if (isOne()) SEL.q = q;
  saveSettings({ quality: q });
  changed();
});
$('c-seg').addEventListener('change', e => { saveSettings({ codec: e.target.value }); changed(); });
$('ct-units').addEventListener('click', e => { const b = e.target.closest('button[data-ct]'); if (b && !b.disabled) { saveSettings({ container: b.dataset.ct }); changed(); } });
$('lang-chips').addEventListener('click', e => { const c = e.target.closest('[data-lang]'); if (c) { SEL.lang = c.dataset.lang; changed(); } });
$('o-hdr').addEventListener('change', e => { saveSettings({ hdr: e.target.checked }); changed(); });
$('o-tags').addEventListener('change', e => { saveSettings({ tags: e.target.checked }); changed(); });
$('o-art').addEventListener('change', e => { saveSettings({ art: e.target.checked }); changed(); });
$('o-cut').addEventListener('change', e => { saveSettings({ cut: e.target.checked }); changed(); });
$('nm-units').addEventListener('click', e => { const b = e.target.closest('button[data-nm]'); if (b) { saveSettings({ names: b.dataset.nm }); changed(); } });
$('ck-units').addEventListener('click', e => {
  const b = e.target.closest('button[data-ck]');
  if (!b) return;
  saveSettings({ cookies: b.dataset.ck });
  units($('ck-units'), 'data-ck', SET.cookies); updateInds(); advSummary();
  if (SET.cookies) toast(`Cookies come from ${b.textContent} from now on.`);
});
$('extra').addEventListener('input', () => { clearTimeout($('extra')._t); $('extra')._t = setTimeout(() => { saveSettings({ extra: $('extra').value }); advSummary(); }, 400); });
$('extra-clear').addEventListener('click', () => { $('extra').value = ''; saveSettings({ extra: '' }); advSummary(); });
$('adv').addEventListener('toggle', () => updateInds());

$('url').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); analyze(); } });
$('url').addEventListener('input', () => {
  clearTimeout(fetchT);
  const v = $('url').value.trim();
  if (looksLikeUrl(v) && v !== V.url) fetchT = setTimeout(() => analyze(v), 450);
});
$('fetch-btn').addEventListener('click', () => analyze());
$('paste-btn').addEventListener('click', async () => {
  try {
    const t = (await navigator.clipboard.readText()).trim();
    if (!t) { toast('The clipboard is empty.'); return; }
    $('url').value = t; analyze(t);
  } catch (_) { $('url').focus(); toast('The browser didn’t allow reading the clipboard — press Ctrl+V in the box.'); }
});
document.addEventListener('paste', e => {                  // a link pasted anywhere outside a text field
  if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]')) return;
  const t = ((e.clipboardData && e.clipboardData.getData('text')) || '').trim();
  if (!t || !looksLikeUrl(t)) return;
  e.preventDefault(); $('url').value = t; analyze(t);
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); startDownload(); return; }
  if (e.key === 'Escape') toggleMenu(false);
  const el = e.target instanceof Element ? e.target : null;
  if ((el && el.closest('input, textarea, select, [contenteditable]')) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ') { if (PL.R && !(el && el.closest('button, a, summary, label'))) { e.preventDefault(); playRow(PL.R); } }
  else if (e.key === '1') setMode('audio'); else if (e.key === '2') setMode('video');
});
document.addEventListener('click', e => {                  // the steppers' soft ripple, on the link and folder boxes' buttons
  const b = e.target.closest('.urlbox button, .pathbox button');
  if (!b || reduceMotion) return;
  const r = b.getBoundingClientRect(), rp = document.createElement('span');
  rp.className = 'ripple';
  rp.style.left = `${e.detail ? e.clientX - r.left : r.width / 2}px`; rp.style.top = `${e.detail ? e.clientY - r.top : r.height / 2}px`;
  b.appendChild(rp); setTimeout(() => rp.remove(), 600);
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const ok = await copyText(b.dataset.copy);
  clearTimeout(b._t);
  b.classList.toggle('done', ok);
  if (!ok) toast('Copy failed — select the value by hand.');
  b._t = setTimeout(() => b.classList.remove('done'), 1100);
});
document.addEventListener('click', e => { if (!e.target.closest('#status-menu')) toggleMenu(false); });

$('folder').value = SET.folder;
$('folder').addEventListener('change', () => { saveSettings({ folder: $('folder').value.trim() }); renderSummary(); renderStatus(); });
$('browse-btn').addEventListener('click', async () => {
  try {
    const r = await api('folder/pick', { folder: SET.folder });
    if (r.folder) { $('folder').value = r.folder; saveSettings({ folder: r.folder }); renderSummary(); toast(`Saving to ${r.folder}`); }
  } catch (e) { toast(e.message); }
});
$('openf-btn').addEventListener('click', () => api('folder/open', { folder: $('folder').value.trim() || SET.folder }).catch(e => toast(e.message)));

$('res').addEventListener('click', e => {
  if (e.target.closest('#dl-btn')) startDownload();
  else if (e.target.closest('[data-retry]')) analyze(V.url);
  else if (e.target.closest('[data-open-adv]')) { $('adv').open = true; $('adv').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  else if (e.target.closest('[data-open-pl]') && isOne() && V.info.playlist_url) { $('url').value = V.info.playlist_url; analyze(V.info.playlist_url); }
});
$('res').addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.tag && isOne()) { V.edit[t.dataset.tag] = t.value.trim(); songHead(); nameExample(); }
  else if (t.id === 'pl-name' && isList()) { V.pl.name = t.value.trim(); nameExample(); renderSummary(); }
  else if (t.id === 'pl-artist' && isList()) V.pl.artist = t.value.trim();
});
$('res').addEventListener('change', e => {
  const t = e.target;
  if (!isList()) return;
  if (t.id === 'pl-album') { V.pl.album = t.checked; $('pl-tags').hidden = !t.checked; changed(); }
  else if (t.id === 'pl-all') {
    V.pl.sel = new Set(t.checked ? V.info.entries.filter(x => x.ok).map(x => x.n) : []);
    $('pl-list').querySelectorAll('input[data-n]').forEach(c => { if (!c.disabled) c.checked = t.checked; });
    listChrome(); changed();
  } else if (t.dataset.n) {
    if (t.checked) V.pl.sel.add(+t.dataset.n); else V.pl.sel.delete(+t.dataset.n);
    listChrome(); changed();
  }
});
$('jobs').addEventListener('click', async e => {
  const wave = e.target.closest('.wave'), b = e.target.closest('[data-act]'), R = ROWS.get((wave || b || e.target).closest('.job'));
  if (!R) return;
  if (wave) {                                         // a finished song's waveform is its seek bar
    if (R.data && R.data.playable) { const r = wave.getBoundingClientRect(); playRow(R, Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width))); }
    return;
  }
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'play') { playRow(R); return; }
  if (!R.id) { if (act === 'remove') dropRow(R); return; }
  try {
    if (act === 'cancel') { b.disabled = true; updateRow(R, Object.assign({}, R.data, { cancelling: true })); }
    const r = await api(`jobs/${R.id}/${act}`, {});
    if (act === 'remove' || act === 'retry') dropRow(R);   // a retry comes back as a new row with the next poll
    else if (r.job) updateRow(R, r.job);
    poll();
  } catch (err) { toast(err.message); }
});
$('jobs').addEventListener('mousemove', e => {
  const wave = e.target.closest('.wave'), R = wave && ROWS.get(wave.closest('.job'));
  if (!R || !R.W || !R.data || R.data.state !== 'done') return;
  const r = wave.getBoundingClientRect();
  R.W.hover = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); R.W.dirty = true; ensureLoop();
});
$('jobs').addEventListener('mouseout', e => {
  const wave = e.target.closest('.wave'), R = wave && ROWS.get(wave.closest('.job'));
  if (R && R.W && !wave.contains(e.relatedTarget)) { R.W.hover = null; R.W.dirty = true; ensureLoop(); }
});
$('clear-btn').addEventListener('click', async () => {
  try {
    await api('jobs/clear', {});
    allRows().filter(R => !jobActive(R.data)).forEach((R, i) => setTimeout(() => dropRow(R), i * 60));
  } catch (e) { toast(e.message); }
});
$('alerts').addEventListener('click', e => {
  const el = e.target.closest('.alert');
  if (!el) return;
  if (e.target.closest('[data-dismiss]')) { popAlert(el); return; }
  const a = e.target.closest('[data-alert-act]');
  if (!a) return;
  const [what, id] = a.dataset.alertAct.split(':'), R = JOBS.get(id);
  popAlert(el);
  if (what === 'retry' && R) api(`jobs/${id}/retry`, {}).then(() => { dropRow(R); poll(); }).catch(err => toast(err.message));
});
$('api-badge').addEventListener('click', () => toggleMenu());
$('status-pop').addEventListener('click', e => {
  const b = e.target.closest('[data-st]');
  if (!b || !STATUS) return;
  const what = b.dataset.st, win = STATUS.os === 'Windows', mac = STATUS.os === 'Darwin';
  if (what === 'update') updateYtdlp();
  else if (what === 'ffmpeg' && !STATUS.ffmpeg) copyCmd(win ? 'winget install Gyan.FFmpeg' : mac ? 'brew install ffmpeg' : 'sudo apt install ffmpeg');
  else if (what === 'js' && !(STATUS.js || []).some(r => r.ok)) copyCmd(win ? 'winget install DenoLand.Deno' : mac ? 'brew install deno' : 'curl -fsSL https://deno.land/install.sh | sh');
  else if (what === 'folder') api('folder/open', { folder: SET.folder }).catch(err => toast(err.message));
  toggleMenu(false);
});
$('motion-on').addEventListener('change', e => setMotion(e.target.checked, true));
addEventListener('resize', () => { updateInds(); moveTabInd(); movePageInd(); });
if (window.matchMedia) { const mq = matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', () => setTimeout(waveColors, 0)); }

/* ---------------- start ---------------- */
setMotion(!reduceMotion, false);
scopeInit();
waveColors();
units($('ck-units'), 'data-ck', SET.cookies);
$('extra').value = SET.extra;
setMode(SET.mode, true);
renderRes();
requestAnimationFrame(() => { movePageInd(); moveTabInd(); updateInds(); numberSteps(); });
if (document.fonts) document.fonts.ready.then(() => { movePageInd(); moveTabInd(); updateInds(); allRows().forEach(R => R.W && waveSize(R)); });
if (!BOOT.token) showAlert('Open this page through the app', 'It only works when Start.bat (or python app.py) serves it — the app prints the address to open.', '');
else { loadStatus(); poll(); }
ensureLoop();
