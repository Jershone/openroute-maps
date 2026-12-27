/* OpenRoute Maps - MapLibre + OpenFreeMap + Photon + Valhalla + NDW traffic. No API keys. */
'use strict';
const G = Geo;
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ic = (n, c = '') => `<svg class="ic ${c}"><use href="#i-${n}"/></svg>`;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const params = new URLSearchParams(location.search);
const SIM = params.has('sim');
const LANG = params.get('lang') === 'nl' ? 'nl-NL' : 'en-US';
const haptic = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };
const store = {
  get(k, d) { try { const v = localStorage.getItem('orm.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('orm.' + k, JSON.stringify(v)); } catch (e) {} },
};
const EMPTY = { type: 'FeatureCollection', features: [] };
const PIN = '98f5374c9ea513f6da83c6c1dd06afac2aa5a0b7';
const APPLE_URL = `https://raw.githubusercontent.com/markmclaren/map-styles/${PIN}/dist/apple-maps.json`;
const STD = { light: 'https://tiles.openfreemap.org/styles/liberty', dark: 'https://tiles.openfreemap.org/styles/dark' };
const HOME = [4.4777, 51.9244];
const MODES = [{ v: 'auto', icon: 'car', label: 'Drive' }, { v: 'pedestrian', icon: 'walk', label: 'Walk' }, { v: 'bicycle', icon: 'bike', label: 'Cycle' }];
const CHIPS = [
  { k: 'home', icon: 'home', label: 'Home' }, { k: 'work', icon: 'work', label: 'Work' },
  { tag: 'amenity:restaurant', q: 'restaurant', icon: 'food', label: 'Restaurants' }, { tag: 'leisure:park', q: 'park', icon: 'park', label: 'Parks' },
  { tag: 'shop:supermarket', q: 'supermarket', icon: 'cart', label: 'Groceries' }, { tag: 'amenity:fuel', q: 'fuel', icon: 'fuel', label: 'Gas' },
  { tag: 'amenity:cafe', q: 'cafe', icon: 'coffee', label: 'Coffee' },
];
const DETAIL = new Set(['place', 'routes', 'needLoc', 'here', 'rerr']);

const S = {
  theme: store.get('theme', 'auto'), mapStyle: store.get('mapStyle', 'apple'), traffic: store.get('traffic', true), voice: store.get('voice', true), mode: store.get('mode', 'auto'),
  avoid: store.get('avoid', { ferry: true, tolls: false, highways: false }), saved: store.get('saved', { home: null, work: null, fav: [] }),
  me: null, shown: null, acc: null, hdg: null, spd: 0, follow: 0, lastTs: 0, lastGap: 1000, watch: null, wantFollow: false,
  place: null, start: null, pickStart: false, reversed: false, routes: [], ri: 0, modeTimes: {}, nav: null, view: 'explore', tab: 'explore', area: '', menu: false,
  geo: { acc: EMPTY, routes: EMPTY, traffic: EMPTY, cat: EMPTY }, recents: store.get('recents', []), tgrid: null, styleLoaded: false, usingCustom: false,
};

/* ---------- helpers ---------- */
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
const lanes = {};
function limited(host, gap, fn) {
  const prev = lanes[host] || Promise.resolve();
  const run = prev.then(async () => {
    const wait = Math.max(0, (lanes[host + ':t'] || 0) + gap - Date.now());
    if (wait) await sleep(wait);
    lanes[host + ':t'] = Date.now();
    return fn();
  });
  lanes[host] = run.catch(() => {});
  return run;
}
function createSeg(box, opts, value, prevIdx, onChange) {
  const idx = Math.max(0, opts.findIndex(o => o.v === value));
  box.className = 'seg';
  box.style.setProperty('--n', opts.length);
  box.style.setProperty('--i', prevIdx ?? idx);
  box.innerHTML = '<i class="thumb"></i>' + opts.map(o => `<button data-v="${o.v}" aria-label="${esc(o.label)}">${o.html}</button>`).join('');
  requestAnimationFrame(() => requestAnimationFrame(() => box.style.setProperty('--i', idx)));
  box.querySelectorAll('button').forEach((b, i) => b.onclick = () => {
    if (b.dataset.v === value) return;
    haptic(6); box.style.setProperty('--i', i); onChange(b.dataset.v, i);
  });
  return idx;
}
const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : '';

/* ---------- map + styles ---------- */
const map = new maplibregl.Map({
  container: 'map', style: { version: 8, sources: {}, layers: [], glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf' },
  center: HOME, zoom: 12, maxPitch: 70, attributionControl: false, fadeDuration: 120, dragRotate: true,
});
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
map.touchZoomRotate.enableRotation();

const resolved = () => S.theme === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : S.theme;
function absolutize(j, base) {
  const fix = u => (typeof u === 'string' && !/^(https?:)?\/\//.test(u)) ? new URL(u, base).href : u;
  j.sprite = fix(j.sprite); j.glyphs = fix(j.glyphs);
  for (const s of Object.values(j.sources || {})) { if (s.url) s.url = fix(s.url); if (s.tiles) s.tiles = s.tiles.map(fix); }
  if (!j.sprite) delete j.sprite;
}
/* dark version of the Apple-style map: keep hues, move lightness */
function rgb2hsl(r, g, b, a) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60;
  }
  return { h, s, l, a };
}
function parseColor(s) {
  if (typeof s !== 'string') return null; s = s.trim(); let m;
  if ((m = /^#([0-9a-f]{3,8})$/i.exec(s))) {
    let h = m[1]; if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join(''); if (h.length !== 6 && h.length !== 8) return null;
    return rgb2hsl(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
  }
  if ((m = /^rgba?\(([^)]+)\)$/i.exec(s))) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(parseFloat); return rgb2hsl(p[0], p[1], p[2], p[3] ?? 1); }
  if ((m = /^hsla?\(([^)]+)\)$/i.exec(s))) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(parseFloat); return { h: p[0], s: p[1] / 100, l: p[2] / 100, a: p[3] ?? 1 }; }
  return null;
}
const hsl = (h, s, l, a) => `hsla(${Math.round(h)},${(Math.min(1, s) * 100).toFixed(1)}%,${(l * 100).toFixed(1)}%,${a})`;
const walkColors = (v, fn) => {
  if (typeof v === 'string') { const c = parseColor(v); return c ? fn(c) : v; }
  if (Array.isArray(v)) return v.map(x => walkColors(x, fn));
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = walkColors(v[k], fn); return o; }
  return v;
};
const D = {
  land: c => hsl(c.h, c.s * .8, .085 + .17 * c.l, c.a), water: c => hsl(c.h, c.s * .9, .08 + .2 * c.l, c.a),
  road: c => hsl(c.h, c.s * .6, .22 + .38 * c.l, c.a), cas: c => hsl(c.h, c.s * .6, .12 + .18 * c.l, c.a),
  text: c => hsl(c.h, c.s * .5, .96 - .6 * c.l, c.a), halo: c => hsl(c.h, c.s * .5, .09 + .1 * c.l, c.a),
};
function darkenStyle(j) {
  for (const l of j.layers) {
    const id = l.id || '', water = /water|ocean|sea|river|canal/i.test(id), cas = /casing|outline|border/i.test(id);
    const rules = {
      'background-color': D.land, 'fill-color': water ? D.water : D.land, 'fill-outline-color': D.land, 'circle-color': D.land, 'fill-extrusion-color': D.land,
      'line-color': water ? D.water : cas ? D.cas : D.road, 'text-color': D.text, 'icon-color': D.text, 'text-halo-color': D.halo, 'icon-halo-color': D.halo,
    };
    if (l.paint) for (const k in l.paint) if (rules[k]) l.paint[k] = walkColors(l.paint[k], rules[k]);
  }
  return j;
}
let appleCache = null;
async function loadApple() {
  if (!appleCache) {
    const r = await fetch(APPLE_URL); if (!r.ok) throw 0;
    const j = await r.json(); if (!j.layers || !j.sources) throw 0; absolutize(j, APPLE_URL); appleCache = j;
  }
  return JSON.parse(JSON.stringify(appleCache));
}
let styleTok = 0;
async function applyStyle() {
  const tok = ++styleTok, theme = resolved();
  document.documentElement.dataset.theme = theme;
  $('meta[name=theme-color]').content = theme === 'dark' ? '#171717' : '#fdfdfd';
  let style = STD[theme]; S.usingCustom = false;
  if (S.mapStyle === 'apple') {
    try { const j = await loadApple(); if (theme === 'dark') darkenStyle(j); style = j; S.usingCustom = true; } catch (e) { /* fall back */ }
  }
  if (tok !== styleTok) return;
  S.styleLoaded = false; S.styleTheme = theme;
  map.setStyle(style, { diff: false });
}
map.on('error', () => {
  if (S.styleLoaded || !S.usingCustom || S.fellBack) return;
  S.fellBack = true; S.usingCustom = false; map.setStyle(STD[S.styleTheme || 'light'], { diff: false });
});
const setSrc = (id, data) => { S.geo[id] = data; const s = map.getSource(id); if (s) s.setData(data); };
function installOverlays() {
  const dark = S.styleTheme === 'dark';
  const first = (map.getStyle().layers || []).find(l => l.type === 'symbol');
  const before = first && first.id;
  for (const id of ['acc', 'routes', 'traffic', 'cat']) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: S.geo[id] });
  const L = l => { if (!map.getLayer(l.id)) map.addLayer(l, before); };
  const line = { 'line-cap': 'round', 'line-join': 'round' };
  const cas = dark ? '#0b2a3d' : '#ffffff', main = dark ? '#5ac8fa' : '#1a73e8', alt = dark ? '#8ab4c8' : '#8e9bb0';
  L({ id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': '#1a73e8', 'fill-opacity': .12 } });
  L({ id: 'acc-line', type: 'line', source: 'acc', paint: { 'line-color': '#1a73e8', 'line-opacity': .35, 'line-width': 1 } });
  L({ id: 'traffic', type: 'circle', source: 'traffic', minzoom: 5, layout: { visibility: S.traffic ? 'visible' : 'none' }, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1.6, 9, 3.2, 12, 5, 16, 9],
    'circle-color': ['step', ['get', 'v'], '#ea4335', 30, '#fb8c00', 60, '#fbbc04', 85, '#34a853'],
    'circle-opacity': .92, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0, 12, 1.2], 'circle-stroke-color': cas } });
  L({ id: 'route-alt-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], false], layout: line, paint: { 'line-color': cas, 'line-width': 9 } });
  L({ id: 'route-alt', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], false], layout: line, paint: { 'line-color': alt, 'line-width': 6 } });
  L({ id: 'route-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], true], layout: line, paint: { 'line-color': cas, 'line-width': 11 } });
  L({ id: 'route', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], true], layout: line, paint: { 'line-color': main, 'line-width': 7 } });
  L({ id: 'cat', type: 'circle', source: 'cat', paint: { 'circle-radius': 7, 'circle-color': dark ? '#7fcfdc' : '#006874', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' } });
}
map.on('style.load', () => { S.styleLoaded = true; installOverlays(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (S.theme === 'auto') applyStyle(); });
applyStyle();

/* ---------- sheet ---------- */
const sheet = $('#sheet'), content = $('#content');
const isDesk = () => matchMedia('(min-width:760px)').matches;
let detent = 'peek';
const detail = () => DETAIL.has(S.view);
const vis = () => ({ peek: detail() ? 190 : 132, half: Math.round(innerHeight * .46), full: sheet.offsetHeight || innerHeight - 140 });
function setDetent(d, animate = true) {
  detent = d;
  sheet.classList.toggle('anim', animate && !reduce); sheet.classList.toggle('full', d === 'full');
  document.body.classList.toggle('sheet-full', d === 'full' && !isDesk());
  const v = vis()[d]; sheet.style.setProperty('--vis', v + 'px'); document.documentElement.style.setProperty('--vis', Math.min(v, innerHeight * .5) + 'px');
}
const mapPad = () => isDesk() ? { top: 90, bottom: 70, left: 440, right: 90 } : { top: detail() ? 150 : 170, bottom: Math.min(vis()[detent], innerHeight * .55) + (detail() ? 0 : 64) + 30, left: 40, right: 70 };
addEventListener('resize', () => setDetent(detent, false));
(function dragSheet() {
  let y0 = 0, v0 = 0, last = 0, dragging = false, down = false, lastY = 0, vel = 0;
  sheet.addEventListener('pointerdown', e => { if (isDesk() || S.nav) return; down = true; dragging = false; y0 = lastY = e.clientY; v0 = vis()[detent]; last = performance.now(); vel = 0; });
  sheet.addEventListener('pointermove', e => {
    if (!down) return; const dy = e.clientY - y0;
    if (!dragging) {
      if (Math.abs(dy) < 8) return;
      if (detent === 'full' && (content.scrollTop > 0 || dy < 0)) { down = false; return; }
      dragging = true; sheet.classList.remove('anim'); sheet.setPointerCapture(e.pointerId); document.activeElement && document.activeElement.blur();
    }
    const now = performance.now(); vel = (lastY - e.clientY) / Math.max(1, now - last); lastY = e.clientY; last = now;
    const h = vis(); sheet.style.setProperty('--vis', Math.max(h.peek - 30, Math.min(h.full, v0 - dy)) + 'px');
  });
  const end = () => {
    if (!down) return; down = false; if (!dragging) return; dragging = false;
    const h = vis(), cur = parseFloat(sheet.style.getPropertyValue('--vis')) + vel * 220;
    let best = 'peek', bd = Infinity; for (const k of ['peek', 'half', 'full']) { const d = Math.abs(h[k] - cur); if (d < bd) { bd = d; best = k; } }
    haptic(5); setDetent(best);
  };
  sheet.addEventListener('pointerup', end); sheet.addEventListener('pointercancel', end);
})();
$('#grab').onclick = () => setDetent(detent === 'peek' ? 'half' : detent === 'half' ? 'full' : 'peek');

/* ---------- views ---------- */
function setView(v, html, title) {
  S.view = v; content.innerHTML = html; content.scrollTop = 0;
  const d = DETAIL.has(v);
  document.body.classList.toggle('mode-detail', d);
  $('#shHead').hidden = d;
  if (title !== undefined) $('#shTitle').textContent = title;
  $('#dirCard').hidden = !(v === 'routes' || v === 'needLoc' || v === 'here' || v === 'rerr');
  $('#fabDir').hidden = d;
  if (isDesk()) return;
  sheet.style.setProperty('--vis', vis()[detent] + 'px');
}
function tabs(t) { S.tab = t; document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.t === t)); }
document.querySelectorAll('.tab').forEach(b => b.onclick = () => { haptic(6); const t = b.dataset.t; closeDetail(); tabs(t); ({ explore: showExplore, saved: showSaved, settings: showSettings })[t](); setDetent(detent === 'peek' ? 'half' : detent); });
function closeDetail() { clearPin(); S.place = null; S.start = null; S.reversed = false; S.menu = false; clearRoutes(); setSrc('cat', EMPTY); }

function itemHtml(p, i, dist) {
  return `<div class="item" data-i="${i}" style="animation-delay:${Math.min(i, 8) * 28}ms"><div class="ico">${ic(p.icon || 'pin')}</div><div class="tx"><b>${esc(p.name)}</b><span>${esc([p.cat, p.sub].filter(Boolean).join(' \u00b7 '))}</span></div>${dist != null ? `<div class="dst">${G.fmtDist(dist)}</div>` : ''}</div>`;
}
function bindList(list) { content.querySelectorAll('.item').forEach(n => n.onclick = () => { haptic(8); selectPlace(list[+n.dataset.i]); }); }
function showExplore() {
  tabs('explore');
  const list = S.recents;
  setView('explore', list.length ? `<div class="sec">Recents</div>` + list.map((p, i) => itemHtml(p, i)).join('') : `<div class="empty">Search for a place, tap a category above, or touch and hold the map to drop a pin.</div>`, S.area || 'Explore');
  bindList(list);
}
function showResults(list, title) {
  const ref = S.me || map.getCenter().toArray();
  setView('results', list.length ? list.map((p, i) => itemHtml(p, i, G.haversine(ref, p.ll))).join('') : '<div class="empty">No results. Try a different search.</div>', title || 'Results');
  bindList(list);
}
function skeleton(title) { setView('results', Array.from({ length: 5 }, () => '<div class="skel"></div>').join(''), title || 'Searching\u2026'); }
function showSaved() {
  tabs('saved');
  const sv = S.saved, rows = [];
  const mk = (p, label, icon) => p ? { ...p, icon, cat: label } : null;
  const list = [mk(sv.home, 'Home', 'home'), mk(sv.work, 'Work', 'work'), ...sv.fav.map(p => ({ ...p, icon: 'star', cat: 'Favorite' }))].filter(Boolean);
  setView('saved', list.length ? list.map((p, i) => itemHtml(p, i)).join('') : '<div class="empty">Nothing saved yet. Open a place and tap Save to set Home, Work or add a favorite.</div>', 'Saved');
  bindList(list);
}
function showSettings() {
  tabs('settings');
  setView('settings', `<div class="sec">Appearance</div><div id="segTheme"></div><div class="sec">Map type</div><div id="segStyle2"></div>
    <label class="row-toggle"><span>Live traffic (NL motorways)</span><input type="checkbox" id="tglTraffic2"><i class="sw"></i></label>
    <div class="note">Map data \u00a9 OpenStreetMap contributors. Tiles: OpenFreeMap. Routing: Valhalla (FOSSGIS demo server). Search: Photon. Traffic: NDW. Weather: Open-Meteo. Apple Maps-style map look from markmclaren/map-styles.</div>`, 'Settings');
  createSeg($('#segTheme'), [{ v: 'auto', html: 'Auto', label: 'Automatic' }, { v: 'light', html: 'Light', label: 'Light' }, { v: 'dark', html: 'Dark', label: 'Dark' }], S.theme, null, v => { S.theme = v; store.set('theme', v); applyStyle(); });
  createSeg($('#segStyle2'), [{ v: 'apple', html: 'Apple look', label: 'Apple look' }, { v: 'standard', html: 'Standard', label: 'Standard' }], S.mapStyle, null, v => { S.mapStyle = v; store.set('mapStyle', v); S.fellBack = false; applyStyle(); });
  const t = $('#tglTraffic2'); t.checked = S.traffic; t.onchange = () => setTraffic(t.checked);
}
function setTraffic(on) {
  S.traffic = on; store.set('traffic', on); haptic(8);
  if (map.getLayer('traffic')) map.setLayoutProperty('traffic', 'visibility', on ? 'visible' : 'none');
  if (on) pollTraffic(); else $('#trafficChip').hidden = true;
}

/* chips */
function buildChips() {
  const row = $('#chipsrow');
  row.innerHTML = CHIPS.map((c, i) => `<button class="gchip" data-i="${i}" style="animation-delay:${i * 35}ms">${ic(c.icon)}${c.k ? esc(S.saved[c.k] ? c.label : c.label) : esc(c.label)}</button>`).join('');
  row.querySelectorAll('.gchip').forEach(b => b.onclick = () => {
    haptic(8); const c = CHIPS[+b.dataset.i];
    if (c.k) { const p = S.saved[c.k]; if (!p) { toast(`Open a place and tap Save to set ${c.label}`); return; } selectPlace(p); planRoute(); return; }
    catSearch(c);
  });
}
async function catSearch(c) {
  closeDetail(); tabs('explore'); skeleton(c.label); setDetent('half');
  const ref = S.me ? { lng: S.me[0], lat: S.me[1] } : map.getCenter();
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(c.q)}&osm_tag=${encodeURIComponent(c.tag)}&limit=20&lat=${ref.lat.toFixed(4)}&lon=${ref.lng.toFixed(4)}`);
    if (!r.ok) throw 0;
    const list = ((await r.json()).features || []).map(fromPhoton).map(p => ({ ...p, icon: c.icon, d: G.haversine([ref.lng, ref.lat], p.ll) })).sort((a, b) => a.d - b.d);
    showResults(list, c.label);
    setSrc('cat', { type: 'FeatureCollection', features: list.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p.ll }, properties: {} })) });
    if (list.length) { const b = list.reduce((a, p) => a.extend(p.ll), new maplibregl.LngLatBounds(list[0].ll, list[0].ll)); map.fitBounds(b, { padding: mapPad(), duration: reduce ? 0 : 800, maxZoom: 16 }); }
  } catch (e) { setView('results', '<div class="empty">Couldn\u2019t load places right now. Try again in a moment.</div>', c.label); }
}

/* ---------- popover ---------- */
$('#fabLayers').onclick = e => {
  e.stopPropagation(); const p = $('#pop'); haptic(6);
  if (!p.hidden) { p.hidden = true; return; }
  createSeg($('#segStyle'), [{ v: 'apple', html: 'Apple look', label: 'Apple look' }, { v: 'standard', html: 'Standard', label: 'Standard' }], S.mapStyle, null, v => { S.mapStyle = v; store.set('mapStyle', v); S.fellBack = false; applyStyle(); });
  $('#tglTraffic').checked = S.traffic; p.hidden = false;
};
$('#tglTraffic').onchange = e => setTraffic(e.target.checked);
document.addEventListener('pointerdown', e => { const p = $('#pop'); if (!p.hidden && !p.contains(e.target) && !$('#fabLayers').contains(e.target)) p.hidden = true; });

/* ---------- compass ---------- */
function syncCompass() {
  const b = map.getBearing(), btn = $('#fabCompass');
  btn.hidden = Math.abs(b) < 1 && map.getPitch() < 1;
  btn.firstElementChild.style.transform = `rotate(${-b}deg)`;
  if (S.hdg != null) meEl.style.setProperty('--h', ((S.hdg - b + 360) % 360) + 'deg');
}
map.on('rotate', syncCompass); map.on('pitch', syncCompass);
$('#fabCompass').onclick = () => { haptic(6); if (S.follow === 2) setFollow(1); map.easeTo({ bearing: 0, pitch: 0, duration: 500 }); };

/* ---------- live location ---------- */
const meEl = document.createElement('div');
meEl.className = 'me'; meEl.innerHTML = '<div class="pulse"></div><div class="cone"></div><div class="dot"></div>';
const meMk = new maplibregl.Marker({ element: meEl, pitchAlignment: 'map', rotationAlignment: 'viewport' });
const kf = { lat: null, lon: null, v: 0, ts: 0 };
function kalman(lat, lon, acc, ts) {
  acc = Math.max(acc || 10, 3);
  if (kf.lat == null || ts - kf.ts > 15000) { kf.lat = lat; kf.lon = lon; kf.v = acc * acc; kf.ts = ts; return [kf.lon, kf.lat, acc]; }
  const dt = Math.max(0, (ts - kf.ts) / 1000); kf.v += dt * 9;
  const K = kf.v / (kf.v + acc * acc);
  kf.lat += K * (lat - kf.lat); kf.lon += K * (lon - kf.lon); kf.v = (1 - K) * kf.v; kf.ts = ts;
  return [kf.lon, kf.lat, Math.sqrt(kf.v)];
}
function startGeo() {
  if (S.watch != null) return;
  if (!navigator.geolocation) { toast('This browser can\u2019t share your location'); return; }
  $('#fabLoc').classList.add('wait');
  S.watch = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 25000 });
}
function onPosErr(e) {
  $('#fabLoc').classList.remove('wait');
  if (e.code === 1) { toast('Location is blocked. Allow it in your browser\u2019s site settings.', 4200); navigator.geolocation.clearWatch(S.watch); S.watch = null; }
  else if (e.code === 3) toast('Still looking for your location\u2026');
}
let firstFix = true;
function onPos(p) {
  const c = p.coords, ts = p.timestamp || Date.now();
  if (S.me && c.accuracy > 120 && (S.acc || 999) < 40 && ts - S.lastTs < 20000) return;
  const prev = S.me;
  const [lon, lat, acc] = kalman(c.latitude, c.longitude, c.accuracy, ts);
  S.me = [lon, lat]; S.acc = acc; S.spd = c.speed ?? 0; S.lastGap = S.lastTs ? ts - S.lastTs : 1000; S.lastTs = ts;
  if (c.heading != null && !isNaN(c.heading) && (c.speed || 0) > 0.8) S.hdg = c.heading;
  else if (prev && G.haversine(prev, S.me) > 6) S.hdg = G.bearingBetween(prev, S.me);
  $('#fabLoc').classList.remove('wait');
  if (!meMk._map) meMk.setLngLat(S.me).addTo(map);
  meEl.classList.toggle('hasH', S.hdg != null);
  moveMe(S.me); setSrc('acc', G.circle(S.me, acc));
  if (firstFix) {
    firstFix = false; weather(S.me); areaName(S.me);
    if (S.wantFollow || (!S.place && !S.nav)) { S.wantFollow = false; setFollow(1); }
  }
  if (S.nav) navUpdate();
  if (S.view === 'needLoc') planRoute();
  if (S.nav) $('#spdV').textContent = Math.round((S.spd || 0) * 3.6);
}
let tw = 0;
function moveMe(to) {
  const from = S.shown || to, t0 = performance.now();
  const dur = reduce ? 0 : Math.min(1100, Math.max(250, S.lastGap));
  cancelAnimationFrame(tw);
  const step = now => {
    const k = dur ? Math.min(1, (now - t0) / dur) : 1;
    const p = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
    S.shown = p; meMk.setLngLat(p);
    if (S.follow) {
      const cam = { center: p };
      if (S.follow === 2 && S.hdg != null) { S.camB = G.lerpAngle(S.camB ?? map.getBearing(), S.hdg, .1); cam.bearing = S.camB; }
      map.jumpTo(cam);
    }
    if (k < 1) tw = requestAnimationFrame(step);
  };
  tw = requestAnimationFrame(step);
}
function setFollow(n, quiet) {
  S.follow = n; S.camB = null;
  const b = $('#fabLoc');
  b.classList.remove('f1', 'f2'); if (n) b.classList.add('f' + n);
  b.firstElementChild.innerHTML = `<use href="#i-arrow${n ? '-fill' : ''}"/>`;
  const zero = { top: 0, bottom: 0, left: 0, right: 0 };
  if (n === 0) { if (!quiet) map.easeTo({ padding: zero, duration: 400 }); return; }
  if (!S.me) return;
  map.easeTo({ center: S.me, zoom: Math.max(map.getZoom(), n === 2 ? 17 : 15.5), pitch: n === 2 ? 55 : 0, padding: n === 2 ? { ...zero, top: Math.round(innerHeight * .32) } : zero, duration: reduce ? 0 : 900 });
}
$('#fabLoc').onclick = () => {
  haptic(8);
  if (S.watch == null && !S.me) { S.wantFollow = true; startGeo(); toast('Finding you\u2026', 1800); return; }
  if (!S.me) { S.wantFollow = true; return; }
  setFollow(S.follow === 0 ? 1 : S.follow === 1 ? 2 : 0);
};
map.on('movestart', e => { if (e.originalEvent && S.follow) setFollow(0, true); });
if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(r => { if (r.state === 'granted') startGeo(); }).catch(() => {});
if (SIM) { S.me = HOME.slice(); S.acc = 8; meMk.setLngLat(S.me).addTo(map); S.shown = S.me; setSrc('acc', G.circle(S.me, 8)); toast('Demo mode: you are at Rotterdam Centraal', 3500); firstFix = false; weather(S.me); }

/* ---------- weather + area name ---------- */
const WX = { 0: ['\u2600\ufe0f', 'Clear'], 1: ['\ud83c\udf24\ufe0f', 'Mostly clear'], 2: ['\u26c5', 'Partly cloudy'], 3: ['\u2601\ufe0f', 'Cloudy'], 45: ['\ud83c\udf2b\ufe0f', 'Fog'], 48: ['\ud83c\udf2b\ufe0f', 'Fog'], 51: ['\ud83c\udf26\ufe0f', 'Drizzle'], 53: ['\ud83c\udf26\ufe0f', 'Drizzle'], 55: ['\ud83c\udf27\ufe0f', 'Drizzle'], 61: ['\ud83c\udf27\ufe0f', 'Rain'], 63: ['\ud83c\udf27\ufe0f', 'Rain'], 65: ['\ud83c\udf27\ufe0f', 'Heavy rain'], 71: ['\ud83c\udf28\ufe0f', 'Snow'], 73: ['\ud83c\udf28\ufe0f', 'Snow'], 75: ['\u2744\ufe0f', 'Heavy snow'], 80: ['\ud83c\udf26\ufe0f', 'Showers'], 81: ['\ud83c\udf27\ufe0f', 'Showers'], 82: ['\u26c8\ufe0f', 'Heavy showers'], 95: ['\u26c8\ufe0f', 'Thunderstorm'] };
async function weather(c) {
  try {
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${c[1].toFixed(3)}&longitude=${c[0].toFixed(3)}&current=temperature_2m,weather_code&minutely_15=precipitation&forecast_minutely_15=8&timezone=auto`;
    const j = await (await fetch(u)).json();
    const k = j.current, w = WX[k.weather_code] || ['\ud83c\udf21\ufe0f', ''];
    let rain = '';
    const pr = j.minutely_15 && j.minutely_15.precipitation;
    if (pr) { const i = pr.findIndex(x => x >= 0.1); if (i === 0) rain = 'Raining now'; else if (i > 0) rain = `Rain in ~${i * 15} min`; }
    const box = $('#wx'); box.hidden = false;
    box.innerHTML = `${w[0]} ${Math.round(k.temperature_2m)}\u00b0${rain ? `<small>${rain}</small>` : `<small>${esc(w[1])}</small>`}`;
  } catch (e) { $('#wx').hidden = true; }
}
if (!SIM) weather(HOME);
setInterval(() => weather(S.me || map.getCenter().toArray()), 10 * 60 * 1000);
async function areaName(ll) {
  try { const r = await reverse(ll); S.area = r.town || r.name; if (S.view === 'explore') $('#shTitle').textContent = S.area; } catch (e) {}
}

/* ---------- live traffic ---------- */
let trafficTimer = 0;
async function pollTraffic() {
  clearTimeout(trafficTimer);
  if (!S.traffic) return;
  const chip = $('#trafficChip');
  try {
    const r = await fetch('/api/traffic'); if (!r.ok) throw 0;
    const d = await r.json();
    if (!d.points || !d.points.length) { chip.hidden = false; chip.innerHTML = 'Traffic loading\u2026'; trafficTimer = setTimeout(pollTraffic, 10000); return; }
    setSrc('traffic', { type: 'FeatureCollection', features: d.points.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p[0], p[1]] }, properties: { v: p[2] } })) });
    S.tgrid = G.buildGrid(d.points);
    chip.hidden = false;
    chip.innerHTML = `<i></i>Traffic \u00b7 ${new Date(d.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) { chip.hidden = true; }
  trafficTimer = setTimeout(pollTraffic, 60000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollTraffic(); });
map.once('load', pollTraffic);

/* ---------- geocoding ---------- */
const photonCache = new Map();
function fromPhoton(f) {
  const p = f.properties || {}, [lon, lat] = f.geometry.coordinates;
  const street = [p.street, p.housenumber].filter(Boolean).join(' ');
  const town = p.city || p.town || p.village || p.district || p.locality || '';
  const name = p.name || street || town || 'Dropped pin';
  const place = [p.postcode, town].filter(Boolean).join(' ');
  const sub = [(p.name && street) ? street : '', place && place !== name ? place : '', p.country].filter(Boolean).join(', ');
  return { name, sub, town: town || name, ll: [lon, lat], cat: p.osm_value && p.osm_value !== 'yes' && p.osm_key !== 'highway' ? cap(p.osm_value.replace(/_/g, ' ')) : '', osm: p.osm_type && p.osm_id ? { type: p.osm_type, id: p.osm_id } : null, ext: p.extent || null };
}
async function photon(q) {
  const c = map.getCenter(), ref = S.me ? { lng: S.me[0], lat: S.me[1] } : c, key = q.toLowerCase() + '|' + ref.lng.toFixed(1) + ref.lat.toFixed(1);
  if (photonCache.has(key)) return photonCache.get(key);
  const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lat=${ref.lat.toFixed(4)}&lon=${ref.lng.toFixed(4)}`);
  if (!r.ok) throw new Error('search ' + r.status);
  const list = ((await r.json()).features || []).map(fromPhoton);
  photonCache.set(key, list); return list;
}
async function reverse(ll) {
  const r = await fetch(`https://photon.komoot.io/reverse?lon=${ll[0].toFixed(6)}&lat=${ll[1].toFixed(6)}`);
  if (!r.ok) throw 0;
  const f = ((await r.json()).features || [])[0]; if (!f) throw 0;
  return fromPhoton(f);
}
async function loadDetails(p) {
  if (!p.osm || p.det) return;
  try {
    const j = await limited('nominatim', 1100, () => fetch(`https://nominatim.openstreetmap.org/lookup?osm_ids=${p.osm.type}${p.osm.id}&format=jsonv2&extratags=1&addressdetails=0`).then(r => { if (!r.ok) throw 0; return r.json(); }));
    const x = (j[0] && j[0].extratags) || {};
    p.det = { hours: x.opening_hours, phone: x.phone || x['contact:phone'], web: x.website || x['contact:website'] };
  } catch (e) { p.det = {}; }
  if (S.place === p && S.view === 'place') showPlace(p);
}

/* ---------- places ---------- */
function saveRecent(p) {
  const r = S.recents.filter(x => !(Math.abs(x.ll[0] - p.ll[0]) < 1e-5 && Math.abs(x.ll[1] - p.ll[1]) < 1e-5));
  r.unshift({ name: p.name, sub: p.sub, ll: p.ll, cat: p.cat, osm: p.osm });
  S.recents = r.slice(0, 8); store.set('recents', S.recents);
}
let pinMk = null;
function setPin(ll) {
  clearPin();
  const outer = document.createElement('div');
  outer.innerHTML = '<div class="pin"><svg viewBox="0 0 34 46"><path d="M17 0C7.6 0 0 7.4 0 16.6 0 29 17 46 17 46s17-17 17-29.4C34 7.4 26.4 0 17 0z" fill="#ea4335"/><circle cx="17" cy="16.5" r="6.5" fill="#7b1c14"/></svg></div>';
  pinMk = new maplibregl.Marker({ element: outer, anchor: 'bottom' }).setLngLat(ll).addTo(map);
}
function clearPin() { if (pinMk) { pinMk.remove(); pinMk = null; } }
function selectPlace(p, fly = true) {
  S.place = p; S.start = null; S.pickStart = false; S.reversed = false; S.menu = false; clearRoutes(); setSrc('cat', EMPTY);
  q.blur(); q.value = ''; $('#qClear').hidden = true;
  setPin(p.ll); showPlace(p); setDetent('half');
  if (fly) {
    const opts = { padding: mapPad(), duration: reduce ? 0 : 900, maxZoom: 16.5 };
    if (p.ext && p.ext.length === 4) map.fitBounds([[p.ext[0], p.ext[3]], [p.ext[2], p.ext[1]]], opts); else map.flyTo({ center: p.ll, zoom: 16, padding: mapPad(), duration: opts.duration });
  }
  if (p.osm && !p.det) loadDetails(p); else if (!p.osm && !p.det) p.det = {};
  saveRecent(p); haptic(10);
}
const shareLink = p => `https://www.openstreetmap.org/?mlat=${p.ll[1].toFixed(6)}&mlon=${p.ll[0].toFixed(6)}#map=17/${p.ll[1].toFixed(6)}/${p.ll[0].toFixed(6)}`;
async function sharePlace(p) {
  const url = shareLink(p);
  try { if (navigator.share) await navigator.share({ title: p.name, url }); else { await navigator.clipboard.writeText(url); toast('Link copied'); } } catch (e) {}
}
function isSaved(p) { const s = S.saved; return [s.home, s.work, ...s.fav].some(x => x && Math.abs(x.ll[0] - p.ll[0]) < 1e-5 && Math.abs(x.ll[1] - p.ll[1]) < 1e-5); }
function savePlace(kind) {
  const p = S.place, mini = { name: p.name, sub: p.sub, ll: p.ll, cat: p.cat, osm: p.osm };
  if (kind === 'fav') { if (!isSaved(p)) S.saved.fav.unshift(mini); } else S.saved[kind] = mini;
  store.set('saved', S.saved); S.menu = false; haptic(10); toast(kind === 'home' ? 'Saved as Home' : kind === 'work' ? 'Saved as Work' : 'Added to favorites'); showPlace(p);
}
function showPlace(p) {
  const d = p.det, loading = p.osm && !d;
  const tel = d && d.phone ? d.phone.split(';')[0].trim() : null;
  let web = d && d.web; if (web && !/^https?:/.test(web)) web = 'https://' + web;
  const rows = [];
  if (d && d.hours) rows.push(`<div class="kv"><small>Hours</small>${esc(d.hours)}</div>`);
  if (tel) rows.push(`<div class="kv"><small>Phone</small><a href="tel:${esc(tel.replace(/\s/g, ''))}">${esc(tel)}</a></div>`);
  if (web) rows.push(`<div class="kv"><small>Website</small><a href="${esc(web)}" target="_blank" rel="noopener">${esc(web.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a></div>`);
  rows.push(`<div class="kv"><small>Coordinates</small>${p.ll[1].toFixed(5)}, ${p.ll[0].toFixed(5)}</div>`);
  const away = S.me ? ` \u00b7 ${G.fmtDist(G.haversine(S.me, p.ll))} away` : '';
  setView('place', `
    <div class="hd"><div><h2>${esc(p.name)}</h2><div class="sub">${esc([p.cat, p.sub].filter(Boolean).join(' \u00b7 '))}${away}</div></div>
      <div class="row"><button class="rb" id="pSave" aria-label="Save">${ic(isSaved(p) ? 'saved-fill' : 'saved')}</button><button class="rb" id="pShare" aria-label="Share">${ic('share')}</button><button class="rb" id="pClose" aria-label="Close">${ic('x')}</button></div></div>
    <div class="pills">
      <button class="pill pri" id="aDir">${ic('dir2', 'f')}Directions</button>
      <button class="pill" id="aStart">${ic('start')}Start</button>
      <button class="pill out" id="aCall" aria-disabled="${tel ? 'false' : 'true'}">${ic('phone')}Call</button>
      <button class="pill out" id="aWeb" aria-disabled="${web ? 'false' : 'true'}">${ic('globe')}Website</button>
    </div>
    ${S.menu ? `<div class="menu"><button data-k="home">${ic('home')}Set as Home</button><button data-k="work">${ic('work')}Set as Work</button><button data-k="fav">${ic('star')}Add to favorites</button></div>` : ''}
    ${loading ? '<div class="skel"></div><div class="skel"></div>' : `<div class="card">${rows.join('')}</div>`}`);
  $('#pClose').onclick = () => { haptic(6); closePlace(); };
  $('#pShare').onclick = () => sharePlace(p);
  $('#pSave').onclick = () => { S.menu = !S.menu; showPlace(p); };
  content.querySelectorAll('.menu button').forEach(b => b.onclick = () => savePlace(b.dataset.k));
  $('#aDir').onclick = () => { haptic(10); planRoute(); };
  $('#aStart').onclick = () => { haptic(10); planRoute(true); };
  $('#aCall').onclick = () => { if (tel) location.href = 'tel:' + tel.replace(/\s/g, ''); };
  $('#aWeb').onclick = () => { if (web) window.open(web, '_blank', 'noopener'); };
}
function closePlace() { closeDetail(); showExplore(); setDetent('peek'); }

/* ---------- search ---------- */
const q = $('#q');
let qTimer = 0, qSeq = 0;
q.addEventListener('focus', () => { if (!isDesk()) setDetent('full'); if (!q.value) { closeDetail(); showExplore(); } });
q.addEventListener('input', () => {
  const v = q.value.trim(); $('#qClear').hidden = !q.value;
  clearTimeout(qTimer);
  if (v.length < 2) { qSeq++; showExplore(); return; }
  qTimer = setTimeout(() => runSearch(v), 350);
});
q.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(qTimer); const v = q.value.trim(); if (v.length > 1) runSearch(v); q.blur(); } if (e.key === 'Escape') { q.value = ''; q.blur(); showExplore(); } });
$('#qClear').onclick = () => { q.value = ''; $('#qClear').hidden = true; q.focus(); showExplore(); haptic(5); };
$('#avatar').onclick = () => { haptic(6); closeDetail(); showSettings(); setDetent('half'); };
async function runSearch(v) {
  const seq = ++qSeq; skeleton();
  try { const list = await photon(v); if (seq === qSeq) showResults(list, 'Results'); }
  catch (e) { if (seq === qSeq) setView('results', '<div class="empty">Search isn\u2019t reachable right now. Check your connection and try again.</div>', 'Results'); }
}

/* ---------- map taps ---------- */
let pressT = 0, popup = null;
async function dropPin(ll) {
  haptic(14);
  const p = { name: 'Dropped pin', sub: '', ll: [ll.lng, ll.lat], cat: '', osm: null, det: {} };
  selectPlace(p, false);
  map.easeTo({ center: p.ll, padding: mapPad(), duration: reduce ? 0 : 500 });
  try { const r = await reverse(p.ll); if (S.place === p) { p.name = r.name; p.sub = r.sub; showPlace(p); } } catch (e) {}
}
map.on('click', e => {
  if (S.nav) return;
  const ids = ['traffic', 'route-alt', 'cat'].filter(id => map.getLayer(id));
  const hit = ids.length ? map.queryRenderedFeatures(e.point, { layers: ids })[0] : null;
  if (hit && hit.layer.id === 'route-alt') { selectRoute(hit.properties.i); return; }
  if (hit && hit.layer.id === 'traffic') {
    if (popup) popup.remove();
    popup = new maplibregl.Popup({ closeButton: false, offset: 10 }).setLngLat(e.lngLat).setHTML(`${Math.round(hit.properties.v)} km/h`).addTo(map); haptic(5); return;
  }
  if (S.pickStart) { S.pickStart = false; S.start = [e.lngLat.lng, e.lngLat.lat]; haptic(10); toast('Start point set'); planRoute(); return; }
  const poi = map.queryRenderedFeatures(e.point).find(f => f.layer.type === 'symbol' && f.properties && (f.properties.name || f.properties['name:latin']));
  if (poi) {
    const ll = poi.geometry.type === 'Point' ? poi.geometry.coordinates : e.lngLat.toArray();
    const p = { name: poi.properties.name || poi.properties['name:latin'], sub: '', ll, cat: cap(String(poi.properties.subclass || poi.properties.class || '').replace(/_/g, ' ')), osm: null, det: {} };
    selectPlace(p, false); map.easeTo({ center: ll, padding: mapPad(), duration: reduce ? 0 : 500 });
    reverse(ll).then(r => { if (S.place === p) { p.sub = r.sub || r.name; showPlace(p); } }).catch(() => {});
  } else if (popup) { popup.remove(); popup = null; }
});
map.on('contextmenu', e => { if (!S.nav) dropPin(e.lngLat); });
map.on('touchstart', e => { if (e.points && e.points.length > 1) return; clearTimeout(pressT); pressT = setTimeout(() => { if (!S.nav) dropPin(e.lngLat); }, 650); });
['touchend', 'touchmove', 'dragstart', 'zoomstart', 'rotatestart'].forEach(ev => map.on(ev, () => clearTimeout(pressT)));

/* ---------- routing ---------- */
async function fetchRoutes(from, to, mode, alternates, heading) {
  const loc0 = { lat: from[1], lon: from[0], type: 'break' };
  if (heading != null) { loc0.heading = Math.round(heading); loc0.heading_tolerance = 60; }
  const co = mode === 'auto' ? { auto: { use_ferry: S.avoid.ferry ? 0 : .5, use_tolls: S.avoid.tolls ? 0 : .5, use_highways: S.avoid.highways ? 0 : 1 } } : undefined;
  const mk = alt => ({ locations: [loc0, { lat: to[1], lon: to[0], type: 'break' }], costing: mode, ...(co ? { costing_options: co } : {}), ...(alt ? { alternates: 2 } : {}), directions_options: { units: 'kilometers', language: LANG } });
  const call = body => limited('valhalla', 1100, () => fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body))));
  let r = await call(mk(alternates));
  if (!r.ok && alternates) r = await call(mk(false));
  if (!r.ok) throw new Error('route ' + r.status);
  const j = await r.json();
  const trips = [j.trip, ...((j.alternates || []).map(a => a.trip))].filter(t => t && t.legs && t.legs[0]);
  if (!trips.length) throw new Error('no route');
  return trips.map(t => {
    const coords = G.decode6(t.legs[0].shape), cum = G.cumulative(coords);
    return {
      coords, cum, dist: cum[cum.length - 1] || 1, time: t.summary.time, delay: 0,
      mans: (t.legs[0].maneuvers || []).map(m => ({ begin: m.begin_shape_index, text: m.instruction, pre: m.verbal_pre_transition_instruction, type: m.type, len: m.length * 1000, time: m.time, street: (m.street_names || [])[0] || '' })),
    };
  });
}
function delaysFor(rs, mode) {
  for (const r of rs) { r.delay = 0; if (mode === 'auto' && S.tgrid) { try { const d = G.trafficDelay(r, S.tgrid); r.delay = d.delay >= 60 ? d.delay : 0; } catch (e) {} } }
}
let planTok = 0, autoStart = false;
async function planRoute(startNow) {
  const p = S.place; if (!p) return;
  const tok = ++planTok; autoStart = !!startNow;
  const me = S.start || S.me;
  const key = JSON.stringify([me, p.ll, S.reversed, S.avoid]); if (S.modeKey !== key) { S.modeTimes = {}; S.modeKey = key; }
  if (!me) { viewNeedLoc(); startGeo(); return; }
  const from = S.reversed ? p.ll : me, to = S.reversed ? me : p.ll;
  if (G.haversine(from, to) < 30) { viewHere(); return; }
  viewRoutes(true); setDetent('half'); $('#dirFromTxt').textContent = S.reversed ? p.name : (S.start ? 'Chosen start' : 'Your location'); $('#dirToTxt').textContent = S.reversed ? 'Your location' : p.name;
  const heading = (!S.start && !S.reversed && (S.spd || 0) > 2 && S.hdg != null) ? S.hdg : null;
  try {
    const rs = await fetchRoutes(from, to, S.mode, true, heading);
    if (tok !== planTok || S.place !== p || S.nav) return;
    delaysFor(rs, S.mode);
    S.routes = rs; S.ri = 0; S.modeTimes[S.mode] = rs[0].time + rs[0].delay;
    drawRoutes(true); viewRoutes(false); fitRoutes();
    if (autoStart && !S.reversed) { autoStart = false; startNav(); return; }
    otherModes(tok, from, to);
  } catch (e) { if (tok === planTok) viewRouteError(); }
}
async function otherModes(tok, from, to) {
  for (const m of MODES) {
    if (m.v === S.mode || S.modeTimes[m.v] != null) continue;
    try {
      const rs = await fetchRoutes(from, to, m.v, false); if (tok !== planTok || S.nav) return;
      delaysFor(rs, m.v); S.modeTimes[m.v] = rs[0].time + rs[0].delay;
      const el = content.querySelector(`.mode[data-m="${m.v}"] .tm`); if (el) el.textContent = G.fmtDur(S.modeTimes[m.v]);
    } catch (e) {}
  }
}
const backTop = () => `<div class="dh"><h2>Directions</h2><div class="row"><button class="rb" id="rClose" aria-label="Close">${ic('x')}</button></div></div>`;
function viewNeedLoc() {
  setView('needLoc', `${backTop()}<div class="big-msg"><h3>Where are you starting?</h3><p>Allow location to route from where you are, or choose a start point on the map.</p>
    <div class="pills" style="justify-content:center;flex-wrap:wrap"><button class="pill pri" id="useLoc">Use my location</button><button class="pill out" id="pickStart">Choose start on map</button></div></div>`);
  $('#dirToTxt').textContent = S.place.name; $('#dirFromTxt').textContent = 'Choose start';
  $('#rClose').onclick = () => backToPlace();
  $('#useLoc').onclick = () => { S.wantFollow = false; startGeo(); toast('Waiting for your location\u2026'); };
  $('#pickStart').onclick = () => { S.pickStart = true; setDetent('peek'); toast('Tap the map to set your start'); };
}
function viewHere() {
  setView('here', `${backTop()}<div class="big-msg"><h3>You\u2019re already here</h3><p>The start and destination are less than 30 m apart.</p><div class="pills" style="justify-content:center"><button class="pill out" id="pickStart">Choose another start</button></div></div>`);
  $('#rClose').onclick = () => backToPlace();
  $('#pickStart').onclick = () => { S.pickStart = true; setDetent('peek'); toast('Tap the map to set your start'); };
}
function viewRouteError() {
  setView('rerr', `${backTop()}<div class="big-msg"><h3>Couldn\u2019t find a route</h3><p>The routing server may be busy, or this trip isn\u2019t possible for this travel mode.</p><div class="pills" style="justify-content:center"><button class="pill pri" id="retry">Try again</button></div></div>`);
  $('#rClose').onclick = () => backToPlace();
  $('#retry').onclick = () => planRoute();
}
function backToPlace() { const p = S.place; S.start = null; S.reversed = false; clearRoutes(); S.pickStart = false; showPlace(p); setDetent('half'); }
$('#dirFrom').onclick = e => { if (e.target.closest('#dirMore')) return; if (S.place) { S.pickStart = true; setDetent('peek'); toast('Tap the map to set your start'); } };
$('#dirSwap').onclick = e => { e.stopPropagation(); if (!S.place) return; haptic(8); S.reversed = !S.reversed; planRoute(); };
$('#dirMore').onclick = e => { e.stopPropagation(); if (S.start) { S.start = null; toast('Using your location'); planRoute(); } };
$('#dirTo').onclick = () => { if (S.place) backToPlace(); };

function viewRoutes(loading) {
  const r0 = S.routes[S.ri];
  const modes = `<div class="modes">${MODES.map(m => `<button class="mode ${m.v === S.mode ? 'on' : ''}" data-m="${m.v}">${ic(m.icon)}<span class="tm">${S.modeTimes[m.v] != null && !loading ? G.fmtDur(S.modeTimes[m.v]) : (m.v === S.mode ? '\u2026' : '')}</span></button>`).join('')}</div>`;
  const avoid = S.mode === 'auto' ? `<div class="avoid">${[['ferry', 'Avoid ferries'], ['tolls', 'Avoid tolls'], ['highways', 'Avoid highways']].map(([k, l]) => `<button class="achip ${S.avoid[k] ? 'on' : ''}" data-k="${k}">${S.avoid[k] ? ic('check') : ''}${l}</button>`).join('')}</div>` : '';
  let main = '<div class="skel"></div><div class="skel"></div>';
  if (!loading && r0) {
    const tot = r0.time + r0.delay, arr = G.fmtClock(new Date(Date.now() + tot * 1000));
    const why = r0.delay ? `Includes about ${Math.round(r0.delay / 60)} min of live traffic delay` : 'Fastest route, usual traffic';
    main = `<div class="big-t ${r0.delay ? 'o' : 'g'}">${G.fmtDur(tot)} <small>(${G.fmtDist(r0.dist)})</small></div><div class="why">${why} \u00b7 arrive ${arr}</div>
      ${S.routes.length > 1 ? `<div class="alts">${S.routes.map((r, i) => i === S.ri ? '' : `<div class="alt" data-i="${i}" style="animation-delay:${i * 60}ms"><div><div class="t">${G.fmtDur(r.time + r.delay)}</div><div class="m">${G.fmtDist(r.dist)}${r.delay ? ` \u00b7 +${Math.round(r.delay / 60)} min traffic` : ''}</div></div><div class="m">Alternative</div></div>`).join('')}</div>` : ''}
      <div class="pills">${S.reversed ? '' : `<button class="pill pri" id="goBtn">${ic('start')}Start</button>`}<button class="pill out" id="stepsBtn">Steps</button><button class="pill out" id="shareBtn">${ic('share')}Share</button></div><div id="steps"></div>
      <div class="note">Times use typical speeds${S.mode === 'auto' ? ', plus an experimental delay estimate from live NDW sensors on Dutch motorways' : ''}. Routing: public Valhalla demo server.</div>`;
  }
  setView('routes', `<div class="dh"><h2>${MODES.find(m => m.v === S.mode).label}</h2><div class="row"><button class="rb" id="rShare" aria-label="Share">${ic('share')}</button><button class="rb" id="rClose" aria-label="Close">${ic('x')}</button></div></div>${modes}${avoid}${main}`);
  $('#rClose').onclick = () => { haptic(6); backToPlace(); };
  $('#rShare').onclick = () => sharePlace(S.place);
  content.querySelectorAll('.mode').forEach(b => b.onclick = () => { if (b.dataset.m === S.mode) return; haptic(8); S.mode = b.dataset.m; store.set('mode', S.mode); planRoute(); });
  content.querySelectorAll('.achip').forEach(b => b.onclick = () => { haptic(8); S.avoid[b.dataset.k] = !S.avoid[b.dataset.k]; store.set('avoid', S.avoid); S.modeTimes = {}; planRoute(); });
  content.querySelectorAll('.alt').forEach(n => n.onclick = () => selectRoute(+n.dataset.i));
  if (!loading && r0) {
    const g = $('#goBtn'); if (g) g.onclick = () => { haptic(14); startNav(); };
    $('#shareBtn').onclick = () => sharePlace(S.place);
    $('#stepsBtn').onclick = () => {
      const box = $('#steps'); if (box.innerHTML) { box.innerHTML = ''; return; }
      box.innerHTML = '<ul class="steps">' + S.routes[S.ri].mans.map(m => `<li>${esc(m.text)}<span>${G.fmtDist(m.len)}</span></li>`).join('') + '</ul>';
    };
  }
}
function selectRoute(i) {
  i = +i; if (!S.routes[i] || i === S.ri) return; S.ri = i; haptic(8);
  drawRoutes(false); viewRoutes(false); drawBubbles();
}
function routeFC() {
  const feats = S.routes.map((r, i) => ({ type: 'Feature', properties: { i, active: i === S.ri }, geometry: { type: 'LineString', coordinates: r.coords } }));
  feats.sort((a, b) => (a.properties.active ? 1 : 0) - (b.properties.active ? 1 : 0));
  return { type: 'FeatureCollection', features: feats };
}
let drawTok = 0, bubbles = [];
function drawBubbles() {
  bubbles.forEach(b => b.remove()); bubbles = [];
  S.routes.forEach((r, i) => {
    const n = r.coords.length, idx = Math.min(n - 1, Math.floor(n * (i === S.ri ? .5 : .32 + .12 * i)));
    const el = document.createElement('div'); const inner = document.createElement('div');
    inner.className = 'rbub ' + (i === S.ri ? 'a' : 'b'); inner.textContent = G.fmtDur(r.time + r.delay); el.appendChild(inner);
    el.onclick = ev => { ev.stopPropagation(); selectRoute(i); };
    bubbles.push(new maplibregl.Marker({ element: el }).setLngLat(r.coords[idx]).addTo(map));
  });
}
function drawRoutes(animate) {
  const full = routeFC(), tok = ++drawTok;
  if (!animate || reduce) { setSrc('routes', full); drawBubbles(); return; }
  const act = full.features[full.features.length - 1], rest = full.features.slice(0, -1), n = act.geometry.coordinates.length, t0 = performance.now();
  (function step(now) {
    if (tok !== drawTok) return;
    const k = Math.min(1, (now - t0) / 800), e = 1 - Math.pow(1 - k, 3), cut = Math.max(2, Math.floor(n * e));
    setSrc('routes', { type: 'FeatureCollection', features: [...rest, { ...act, geometry: { type: 'LineString', coordinates: act.geometry.coordinates.slice(0, cut) } }] });
    if (k < 1) requestAnimationFrame(step); else { setSrc('routes', full); drawBubbles(); }
  })(t0);
}
function clearRoutes() { drawTok++; planTok++; S.routes = []; S.ri = 0; S.modeTimes = {}; bubbles.forEach(b => b.remove()); bubbles = []; setSrc('routes', EMPTY); }
function fitRoutes() {
  const pts = S.routes[S.ri].coords, b = pts.reduce((a, c) => a.extend(c), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: mapPad(), duration: reduce ? 0 : 900, maxZoom: 17 });
}
$('#fabDir').onclick = () => { haptic(8); if (S.place) planRoute(); else { q.focus(); toast('Search for a destination'); } };

/* ---------- navigation ---------- */
const ARROW_ROT = { 1: 0, 2: 0, 3: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 35, 10: 90, 11: 135, 12: 180, 13: -180, 14: -135, 15: -90, 16: -35, 17: 0, 18: 45, 19: -45, 20: 45, 21: -45, 22: 0, 23: 30, 24: -30, 25: 0, 37: 20, 38: -20 };
function maneuverIcon(m) {
  const box = $('#navIcon');
  if (m.type === 4 || m.type === 5 || m.type === 6) { box.innerHTML = '<span style="font-size:26px">\ud83c\udfc1</span>'; return; }
  if (m.type >= 26 && m.type <= 27) { box.innerHTML = '<span style="font-size:28px">\u27f3</span>'; return; }
  box.innerHTML = ic('up'); box.firstElementChild.style.transform = `rotate(${ARROW_ROT[m.type] ?? 0}deg)`;
}
function speak(t) {
  if (!S.voice || !t || !('speechSynthesis' in window)) return;
  try { const u = new SpeechSynthesisUtterance(t); u.lang = LANG; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {}
}
async function lockScreen() { try { S.wl = await navigator.wakeLock.request('screen'); } catch (e) {} }
function startNav() {
  const r = S.routes[S.ri]; if (!r) return;
  S.nav = { route: r, idx: 0, along: 0, off: 0, lastReroute: 0, spoken: new Set(), arrived: false };
  document.body.classList.add('navmode'); sheet.classList.add('gone'); clearTimeout(pressT); bubbles.forEach(b => b.remove()); bubbles = [];
  ['#navTop', '#navSide', '#navBottom', '#speedo'].forEach(s => $(s).hidden = false); $('#pop').hidden = true;
  updateVoiceBtn(); setFollow(2); lockScreen();
  if (r.mans[0]) speak(r.mans[0].pre || r.mans[0].text);
  navUpdate();
  if (SIM) startSim();
}
function endNav(msg) {
  if (!S.nav) return;
  clearInterval(S.sim); S.sim = 0; S.nav = null;
  try { S.wl && S.wl.release(); } catch (e) {} try { speechSynthesis.cancel(); } catch (e) {}
  document.body.classList.remove('navmode'); sheet.classList.remove('gone');
  ['#navTop', '#navSide', '#navBottom', '#speedo'].forEach(s => $(s).hidden = true);
  setFollow(1); S.follow = S.me ? 1 : 0;
  map.easeTo({ center: S.me || map.getCenter(), pitch: 0, bearing: 0, zoom: 15.5, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 700 });
  if (msg) toast(msg, 3500);
  closePlace();
}
function navUpdate() {
  const n = S.nav; if (!n || !S.me || n.arrived) return;
  const r = n.route;
  let s = G.snap(r.coords, r.cum, S.me, n.idx, 90);
  if (s.d > 60) { const s2 = G.snap(r.coords, r.cum, S.me, 0, r.coords.length); if (s2.d < s.d) s = s2; }
  n.off = s.d > 50 ? n.off + 1 : 0;
  if (n.off >= 3 && Date.now() - n.lastReroute > 8000) reroute();
  n.idx = s.i; n.along = s.along;
  const rem = Math.max(0, r.dist - s.along), remT = (r.time + r.delay) * (rem / r.dist);
  let mi = r.mans.findIndex(m => m.begin > s.i); if (mi < 0) mi = r.mans.length - 1;
  const m = r.mans[mi], dTo = Math.max(0, r.cum[Math.min(m.begin, r.cum.length - 1)] - s.along);
  $('#navDist').textContent = G.fmtDist(dTo) + ' to';
  $('#navText').textContent = m.text || '';
  if (n.mi !== mi) { n.mi = mi; maneuverIcon(m); const e0 = $('#navIcon'); e0.style.transform = 'scale(1.25)'; setTimeout(() => e0.style.transform = '', 240); haptic(12); }
  const thr = S.mode === 'auto' ? 220 : 70;
  if (dTo < thr && !n.spoken.has(mi)) { n.spoken.add(mi); speak(m.pre || m.text); }
  $('#nbMin').textContent = G.fmtDur(remT);
  $('#nbSub').textContent = `${rem < 950 ? Math.round(rem) + ' m' : (rem / 1000).toFixed(rem < 10000 ? 1 : 0) + ' km'} \u2022 ${G.fmtClock(new Date(Date.now() + remT * 1000))}`;
  if (rem < 25) { n.arrived = true; speak('You have arrived.'); haptic([30, 60, 30]); setTimeout(() => endNav('You\u2019ve arrived'), 1800); }
}
async function reroute() {
  const n = S.nav; if (!n) return;
  n.lastReroute = Date.now(); toast('Rerouting\u2026', 2000);
  try {
    const rs = await fetchRoutes(S.me, S.place.ll, S.mode, false, (S.spd || 0) > 2 ? S.hdg : null);
    if (!S.nav) return;
    delaysFor(rs, S.mode);
    S.routes = rs; S.ri = 0; n.route = rs[0]; n.idx = 0; n.off = 0; n.mi = -1; n.spoken = new Set(); drawRoutes(false); bubbles.forEach(b => b.remove()); bubbles = [];
  } catch (e) { toast('Couldn\u2019t reroute'); }
}
function updateVoiceBtn() { const b = $('#nbVoice'); b.classList.toggle('off', !S.voice); b.innerHTML = ic(S.voice ? 'sound' : 'mute'); }
$('#nbVoice').onclick = () => { S.voice = !S.voice; store.set('voice', S.voice); if (!S.voice) try { speechSynthesis.cancel(); } catch (e) {} updateVoiceBtn(); haptic(6); };
$('#nbEnd').onclick = () => { haptic(12); endNav(); };
$('#nbCompass').onclick = () => { haptic(6); setFollow(2); };
$('#nbOverview').onclick = () => {
  haptic(6); if (!S.nav) return; setFollow(0, true);
  const pts = S.nav.route.coords, b = pts.reduce((a, c) => a.extend(c), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: { top: 190, bottom: 170, left: 40, right: 90 }, pitch: 0, bearing: 0, duration: 800 });
  setTimeout(() => { if (S.nav && !S.follow) setFollow(2); }, 7000);
};
function startSim() {
  const r = S.nav.route; let d = 0;
  S.sim = setInterval(() => {
    d = Math.min(r.dist, d + 22);
    const a = G.pointAt(r.coords, r.cum, d), b = G.pointAt(r.coords, r.cum, Math.min(r.dist, d + 8));
    onPos({ coords: { latitude: a.p[1], longitude: a.p[0], accuracy: 5, heading: G.bearingBetween(a.p, b.p), speed: 22 }, timestamp: Date.now() });
  }, 1000);
}

/* ---------- boot ---------- */
buildChips();
showExplore();
setDetent('peek', false);
if (!SIM) areaName(HOME);
