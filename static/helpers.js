/* Music Downloader — small shared helpers: DOM lookup, icons, the key/value grid and the notes list.
   Classic script, loaded first. */
'use strict';

const $ = id => document.getElementById(id);
const ICON_COPY = '<svg class="i-cp" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>';
const ICON_OK = '<svg class="i-ok" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" pathLength="1"/></svg>';
const ICON_DL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10"/></svg>';
const ICON_PLAY = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.2v9.6L12.6 8z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="3" width="2.8" height="10" rx=".6"/><rect x="9.2" y="3" width="2.8" height="10" rx=".6"/></svg>';

const notesHTML = list => list.length
  ? `<ul class="notes">${list.map(([lv, t], i) => `<li class="${lv}" style="--i:${i}"><span>${keyed(t, `n${i}`)}</span></li>`).join('')}</ul>` : '';

/* give every run of text between tags its own roll key, so sentences with <b> parts roll without losing the markup */
function keyed(html, k) { return String(html).split(/(<[^>]+>)/).map((p, j) => !p || p[0] === '<' ? p : `<span data-k="${k}.${j}">${p}</span>`).join(''); }

/* items: [label, displayed value, value to copy (null = no button), roll key (default: the label)] */
function kvGrid(items) {
  return `<div class="kv">${items.map(([k, v, c, key = k], i) => `<div style="--i:${i}"><span class="k" data-k="L:${key}">${k}</span><span class="val"><b data-k="${key}">${v}</b>${
    c == null ? '' : `<button type="button" class="kcopy" data-copy="${c}" title="Copy ${c}" aria-label="Copy ${k}: ${c}">${ICON_COPY}${ICON_OK}</button>`
  }</span></div>`).join('')}</div>`;
}
