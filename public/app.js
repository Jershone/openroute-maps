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
const STYLE_URL = { light: `https://raw.githubusercontent.com/markmclaren/map-styles/${PIN}/dist/apple-maps.json`, dark: 'https://tiles.openfreemap.org/styles/dark' };
const STYLE_FALLBACK = { light: 'https://tiles.openfreemap.org/styles/liberty', dark: 'https://tiles.openfreemap.org/styles/dark' };
const HOME = [4.4777, 51.9244];

const S = {
  theme: store.get('theme', 'auto'), traffic: store.get('traffic', true), voice: store.get('voice', true), mode: store.get('mode', 'auto'),
  me: null, shown: null, acc: null, hdg: null, spd: 0, follow: 0, lastTs: 0, lastGap: 1000, watch: null, wantFollow: false,
  place: null, start: null, pickStart: false, routes: [], ri: 0, nav: null, view: 'home',
  geo: { acc: EMPTY, routes: EMPTY, traffic: EMPTY }, recents: store.get('recents', []), tgrid: null, styleLoaded: false, usingCustom: false,
};

/* ---------- small UI helpers ---------- */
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

/* ---------- map ---------- */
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
let styleTok = 0;
async function applyStyle() {
  const tok = ++styleTok, theme = resolved();
  document.documentElement.dataset.theme = theme;
  $('meta[name=theme-color]').content = theme === 'dark' ? '#1c1c1e' : '#f2f2f7';
  let style = STYLE_FALLBACK[theme]; S.usingCustom = false;
  if (theme === 'light') {
    try {
      const r = await fetch(STYLE_URL.light); if (!r.ok) throw 0;
      const j = await r.json(); if (!j.layers || !j.sources) throw 0;
      absolutize(j, STYLE_URL.light); style = j; S.usingCustom = true;
    } catch (e) { /* use fallback */ }
  }
  if (tok !== styleTok) return;
  S.styleLoaded = false; S.styleTheme = theme;
  map.setStyle(style, { diff: false });
}
map.on('error', e => {
  if (S.styleLoaded || !S.usingCustom || S.fellBack) return;
  S.fellBack = true; S.usingCustom = false;
  map.setStyle(STYLE_FALLBACK.light, { diff: false });
});
const setSrc = (id, data) => { S.geo[id] = data; const s = map.getSource(id); if (s) s.setData(data); };

function installOverlays() {
  const dark = S.styleTheme === 'dark';
  const first = (map.getStyle().layers || []).find(l => l.type === 'symbol');
  const before = first && first.id;
  for (const id of ['acc', 'routes', 'traffic']) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: S.geo[id] });
  const L = l => { if (!map.getLayer(l.id)) map.addLayer(l, before); };
  const line = { 'line-cap': 'round', 'line-join': 'round' };
  const cas = dark ? '#1c1c1e' : '#ffffff';
  L({ id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': '#0a84ff', 'fill-opacity': .12 } });
  L({ id: 'acc-line', type: 'line', source: 'acc', paint: { 'line-color': '#0a84ff', 'line-opacity': .35, 'line-width': 1 } });
  L({ id: 'traffic', type: 'circle', source: 'traffic', minzoom: 5, layout: { visibility: S.traffic ? 'visible' : 'none' }, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1.6, 9, 3.2, 12, 5, 16, 9],
    'circle-color': ['step', ['get', 'v'], '#ff3b30', 30, '#ff9500', 60, '#ffcc00', 85, '#34c759'],
    'circle-opacity': .92, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0, 12, 1.2], 'circle-stroke-color': cas } });
  L({ id: 'route-alt-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], false], layout: line, paint: { 'line-color': cas, 'line-width': 9 } });
  L({ id: 'route-alt', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], false], layout: line, paint: { 'line-color': '#8e9bb0', 'line-width': 6 } });
  L({ id: 'route-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], true], layout: line, paint: { 'line-color': cas, 'line-width': 11 } });
  L({ id: 'route', type: 'line', source: 'routes', filter: ['==', ['get', 'active'], true], layout: line, paint: { 'line-color': dark ? '#4aa3ff' : '#2f7cf6', 'line-width': 7 } });
}
map.on('style.load', () => { S.styleLoaded = true; installOverlays(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (S.theme === 'auto') applyStyle(); });
applyStyle();

/* ---------- sheet (draggable detents) ---------- */
const sheet = $('#sheet');
const isDesk = () => matchMedia('(min-width:760px)').matches;
let detent = 'peek';
const vis = () => ({ peek: 96, half: Math.round(innerHeight * .46), full: innerHeight - 56 });
function setDetent(d, animate = true) {
  detent = d;
  sheet.classList.toggle('anim', animate && !reduce);
  sheet.classList.toggle('full', d === 'full');
  sheet.style.setProperty('--vis', vis()[d] + 'px');
}
const mapPad = () => isDesk() ? { top: 90, bottom: 70, left: 430, right: 90 } : { top: 110, bottom: vis()[detent] + 30, left: 40, right: 70 };
setDetent('peek', false);
addEventListener('resize', () => setDetent(detent, false));

(function dragSheet() {
  let y0 = 0, v0 = 0, t0 = 0, last = 0, dragging = false, down = false, lastY = 0, vel = 0;
  sheet.addEventListener('pointerdown', e => { if (isDesk() || S.nav) return; down = true; dragging = false; y0 = lastY = e.clientY; v0 = vis()[detent]; t0 = last = performance.now(); vel = 0; });
  sheet.addEventListener('pointermove', e => {
    if (!down) return;
    const dy = e.clientY - y0;
    if (!dragging) {
      if (Math.abs(dy) < 8) return;
      const c = $('#content');
      if (detent === 'full' && c.scrollTop > 0) { down = false; return; }
      if (detent === 'full' && dy < 0) { down = false; return; }
      dragging = true; sheet.classList.remove('anim'); sheet.setPointerCapture(e.pointerId); document.activeElement && document.activeElement.blur();
    }
    const now = performance.now(); vel = (lastY - e.clientY) / Math.max(1, now - last); lastY = e.clientY; last = now;
    const h = vis(); const v = Math.max(h.peek - 20, Math.min(h.full, v0 - dy));
    sheet.style.setProperty('--vis', v + 'px');
  });
  const end = () => {
    if (!down) return; down = false;
    if (!dragging) return; dragging = false;
    const h = vis(); const cur = parseFloat(sheet.style.getPropertyValue('--vis')) + vel * 220;
    let best = 'peek', bd = Infinity;
    for (const k of ['peek', 'half', 'full']) { const d = Math.abs(h[k] - cur); if (d < bd) { bd = d; best = k; } }
    haptic(5); setDetent(best);
  };
  sheet.addEventListener('pointerup', end); sheet.addEventListener('pointercancel', end);
})();
$('#grab').onclick = () => setDetent(detent === 'peek' ? 'half' : detent === 'half' ? 'full' : 'peek');

/* ---------- theme + layers popover ---------- */
function buildPop() {
  createSeg($('#segTheme'), [{ v: 'auto', html: 'Auto', label: 'Automatic' }, { v: 'light', html: 'Light', label: 'Light' }, { v: 'dark', html: 'Dark', label: 'Dark' }], S.theme, null, v => {
    S.theme = v; store.set('theme', v); applyStyle();
  });
  $('#tglTraffic').checked = S.traffic;
}
$('#btnLayers').onclick = e => { e.stopPropagation(); const p = $('#pop'); if (p.hidden) { buildPop(); p.hidden = false; } else p.hidden = true; haptic(6); };
document.addEventListener('pointerdown', e => { const p = $('#pop'); if (!p.hidden && !p.contains(e.target) && !$('#btnLayers').contains(e.target)) p.hidden = true; });
$('#tglTraffic').onchange = e => {
  S.traffic = e.target.checked; store.set('traffic', S.traffic); haptic(8);
  if (map.getLayer('traffic')) map.setLayoutProperty('traffic', 'visibility', S.traffic ? 'visible' : 'none');
  if (S.traffic) pollTraffic(); else $('#trafficChip').hidden = true;
};

/* ---------- compass ---------- */
function syncCompass() {
  const b = map.getBearing(), btn = $('#btnCompass');
  btn.hidden = Math.abs(b) < 1 && map.getPitch() < 1;
  btn.firstElementChild.style.transform = `rotate(${-b}deg)`;
  if (S.hdg != null) meEl.style.setProperty('--h', ((S.hdg - b + 360) % 360) + 'deg');
}
map.on('rotate', syncCompass); map.on('pitch', syncCompass);
$('#btnCompass').onclick = () => { haptic(6); if (S.follow === 2) setFollow(1); map.easeTo({ bearing: 0, pitch: 0, duration: 500 }); };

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
  if (!navigator.geolocation) { toast('This browser can’t share your location'); return; }
  $('#btnLoc').classList.add('wait');
  S.watch = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 25000 });
}
function onPosErr(e) {
  $('#btnLoc').classList.remove('wait');
  if (e.code === 1) { toast('Location is blocked. Allow it in your browser’s site settings.', 4200); navigator.geolocation.clearWatch(S.watch); S.watch = null; }
  else if (e.code === 3) toast('Still looking for your location…');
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
  $('#btnLoc').classList.remove('wait');
  if (!meMk._map) meMk.setLngLat(S.me).addTo(map);
  meEl.classList.toggle('hasH', S.hdg != null);
  moveMe(S.me); setSrc('acc', G.circle(S.me, acc));
  if (firstFix) {
    firstFix = false; weather(S.me);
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
  const b = $('#btnLoc');
  b.className = n ? 'f' + n : '';
  b.firstElementChild.innerHTML = `<use href="#i-arrow${n ? '-fill' : ''}"/>`;
  const zero = { top: 0, bottom: 0, left: 0, right: 0 };
  if (n === 0) { if (!quiet) map.easeTo({ padding: zero, duration: 400 }); return; }
  if (!S.me) return;
  map.easeTo({ center: S.me, zoom: Math.max(map.getZoom(), n === 2 ? 17 : 15.5), pitch: n === 2 ? 55 : 0, padding: n === 2 ? { ...zero, top: Math.round(innerHeight * .32) } : zero, duration: reduce ? 0 : 900 });
}
$('#btnLoc').onclick = () => {
  haptic(8);
  if (S.watch == null && !S.me) { S.wantFollow = true; startGeo(); toast('Finding you…', 1800); return; }
  if (!S.me) { S.wantFollow = true; return; }
  setFollow(S.follow === 0 ? 1 : S.follow === 1 ? 2 : 0);
};
map.on('movestart', e => { if (e.originalEvent && S.follow) setFollow(0, true); });
if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(r => { if (r.state === 'granted') startGeo(); }).catch(() => {});
if (SIM) { S.me = HOME.slice(); S.acc = 8; meMk.setLngLat(S.me).addTo(map); S.shown = S.me; setSrc('acc', G.circle(S.me, 8)); toast('Demo mode: you are at Rotterdam Centraal', 3500); firstFix = false; weather(S.me); }

/* ---------- weather ---------- */
const WX = { 0: ['☀️', 'Clear'], 1: ['🌤️', 'Mostly clear'], 2: ['⛅', 'Partly cloudy'], 3: ['☁️', 'Cloudy'], 45: ['🌫️', 'Fog'], 48: ['🌫️', 'Fog'], 51: ['🌦️', 'Drizzle'], 53: ['🌦️', 'Drizzle'], 55: ['🌧️', 'Drizzle'], 61: ['🌧️', 'Rain'], 63: ['🌧️', 'Rain'], 65: ['🌧️', 'Heavy rain'], 71: ['🌨️', 'Snow'], 73: ['🌨️', 'Snow'], 75: ['❄️', 'Heavy snow'], 80: ['🌦️', 'Showers'], 81: ['🌧️', 'Showers'], 82: ['⛈️', 'Heavy showers'], 95: ['⛈️', 'Thunderstorm'] };
async function weather(c) {
  try {
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${c[1].toFixed(3)}&longitude=${c[0].toFixed(3)}&current=temperature_2m,weather_code&minutely_15=precipitation&forecast_minutely_15=8&timezone=auto`;
    const j = await (await fetch(u)).json();
    const k = j.current, w = WX[k.weather_code] || ['🌡️', ''];
    let rain = '';
    const pr = j.minutely_15 && j.minutely_15.precipitation;
    if (pr) { const i = pr.findIndex(x => x >= 0.1); if (i === 0) rain = 'Raining now'; else if (i > 0) rain = `Rain in ~${i * 15} min`; }
    const box = $('#wx'); box.hidden = false;
    box.innerHTML = `${w[0]} ${Math.round(k.temperature_2m)}° ${esc(w[1])}${rain ? `<small>${rain}</small>` : ''}`;
  } catch (e) { $('#wx').hidden = true; }
}
if (!SIM) weather(HOME);
setInterval(() => weather(S.me || map.getCenter().toArray()), 10 * 60 * 1000);

/* ---------- live traffic (NDW via /api/traffic) ---------- */
let trafficTimer = 0;
async function pollTraffic() {
  clearTimeout(trafficTimer);
  if (!S.traffic) return;
  const chip = $('#trafficChip');
  try {
    const r = await fetch('/api/traffic'); if (!r.ok) throw 0;
    const d = await r.json();
    if (!d.points || !d.points.length) { chip.hidden = false; chip.innerHTML = 'Traffic loading…'; trafficTimer = setTimeout(pollTraffic, 10000); return; }
    setSrc('traffic', { type: 'FeatureCollection', features: d.points.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p[0], p[1]] }, properties: { v: p[2] } })) });
    S.tgrid = G.buildGrid(d.points);
    chip.hidden = false;
    chip.innerHTML = `<i></i>Traffic · ${new Date(d.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) { chip.hidden = true; }
  trafficTimer = setTimeout(pollTraffic, 60000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollTraffic(); });
map.once('load', pollTraffic);

/* ---------- geocoding (Photon for typing, Nominatim for details) ---------- */
const photonCache = new Map();
function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
function fromPhoton(f) {
  const p = f.properties || {}, [lon, lat] = f.geometry.coordinates;
  const street = [p.street, p.housenumber].filter(Boolean).join(' ');
  const name = p.name || street || p.city || 'Dropped pin';
  const town = p.city || p.town || p.village || p.district || p.locality || '';
  const sub = [(p.name && street) ? street : '', town && town !== name ? town : '', p.state && p.state !== town ? p.state : '', p.country].filter(Boolean).join(', ');
  return { name, sub, ll: [lon, lat], cat: p.osm_value && p.osm_value !== 'yes' ? cap(p.osm_value.replace(/_/g, ' ')) : '', osm: p.osm_type && p.osm_id ? { type: p.osm_type, id: p.osm_id } : null, ext: p.extent || null };
}
async function photon(q) {
  const c = map.getCenter(), key = q.toLowerCase() + '|' + c.lng.toFixed(1) + c.lat.toFixed(1);
  if (photonCache.has(key)) return photonCache.get(key);
  const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lat=${c.lat.toFixed(4)}&lon=${c.lng.toFixed(4)}`);
  if (!r.ok) throw new Error('search ' + r.status);
  const list = ((await r.json()).features || []).map(fromPhoton);
  photonCache.set(key, list); return list;
}
async function reverse(ll) {
  const r = await fetch(`https://photon.komoot.io/reverse?lon=${ll[0].toFixed(6)}&lat=${ll[1].toFixed(6)}`);
  if (!r.ok) throw 0;
  const f = ((await r.json()).features || [])[0]; if (!f) throw 0;
  const p = fromPhoton(f); return p;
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

/* ---------- views ---------- */
const content = $('#content');
function setView(v, html) { S.view = v; content.innerHTML = html; content.scrollTop = 0; }
function itemHtml(p, i) {
  return `<div class="item" data-i="${i}" style="animation-delay:${Math.min(i, 8) * 28}ms"><div class="ico">${ic('pin')}</div><div><b>${esc(p.name)}</b><span>${esc([p.cat, p.sub].filter(Boolean).join(' · '))}</span></div></div>`;
}
function showHome() {
  const list = S.recents;
  setView('home', list.length ? `<div class="sec">Recents</div>` + list.map(itemHtml).join('') : `<div class="empty">Search for a place, or touch and hold the map to drop a pin.</div>`);
  bindList(list);
}
function bindList(list) { content.querySelectorAll('.item').forEach(n => n.onclick = () => { haptic(8); selectPlace(list[+n.dataset.i]); }); }
function showResults(list) {
  setView('results', list.length ? list.map(itemHtml).join('') : '<div class="empty">No results. Try a different search.</div>');
  bindList(list);
}
function skeleton(n = 4) { setView('results', Array.from({ length: n }, () => '<div class="skel"></div>').join('')); }

function saveRecent(p) {
  const r = S.recents.filter(x => !(Math.abs(x.ll[0] - p.ll[0]) < 1e-5 && Math.abs(x.ll[1] - p.ll[1]) < 1e-5));
  r.unshift({ name: p.name, sub: p.sub, ll: p.ll, cat: p.cat, osm: p.osm });
  S.recents = r.slice(0, 8); store.set('recents', S.recents);
}

let pinMk = null;
function setPin(ll) {
  clearPin();
  const outer = document.createElement('div');
  outer.innerHTML = '<div class="pin"><svg viewBox="0 0 34 44"><path d="M17 0C7.6 0 0 7.4 0 16.6 0 29 17 44 17 44s17-15 17-27.4C34 7.4 26.4 0 17 0z" fill="#ff3b30"/><circle cx="17" cy="16.5" r="6" fill="#fff"/></svg></div>';
  pinMk = new maplibregl.Marker({ element: outer, anchor: 'bottom' }).setLngLat(ll).addTo(map);
}
function clearPin() { if (pinMk) { pinMk.remove(); pinMk = null; } }

function selectPlace(p, fly = true) {
  S.place = p; S.start = null; S.pickStart = false; clearRoutes();
  q.blur(); $('#q').value = ''; $('#qClear').hidden = true;
  setPin(p.ll); showPlace(p); setDetent('half');
  if (fly) {
    const opts = { padding: mapPad(), duration: reduce ? 0 : 900, maxZoom: 16.5 };
    if (p.ext && p.ext.length === 4) map.fitBounds([[p.ext[0], p.ext[3]], [p.ext[2], p.ext[1]]], opts); else map.flyTo({ center: p.ll, zoom: 16, padding: mapPad(), duration: opts.duration });
  }
  if (p.osm && !p.det) loadDetails(p); else if (!p.osm && !p.det) p.det = {};
  haptic(10);
}
function shareLink(p) { return `https://www.openstreetmap.org/?mlat=${p.ll[1].toFixed(6)}&mlon=${p.ll[0].toFixed(6)}#map=17/${p.ll[1].toFixed(6)}/${p.ll[0].toFixed(6)}`; }
function showPlace(p) {
  const d = p.det, loading = p.osm && !d;
  const tel = d && d.phone ? d.phone.split(';')[0].trim() : null;
  let web = d && d.web; if (web && !/^https?:/.test(web)) web = 'https://' + web;
  const rows = [];
  if (d && d.hours) rows.push(`<div class="kv"><small>Hours</small>${esc(d.hours)}</div>`);
  if (tel) rows.push(`<div class="kv"><small>Phone</small><a href="tel:${esc(tel.replace(/\s/g, ''))}">${esc(tel)}</a></div>`);
  if (web) rows.push(`<div class="kv"><small>Website</small><a href="${esc(web)}" target="_blank" rel="noopener">${esc(web.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a></div>`);
  rows.push(`<div class="kv"><small>Coordinates</small>${p.ll[1].toFixed(5)}, ${p.ll[0].toFixed(5)}</div>`);
  setView('place', `
    <div class="hd"><div><h2>${esc(p.name)}</h2><div class="sub">${esc([p.cat, p.sub].filter(Boolean).join(' · '))}</div></div><button class="x" id="pClose" aria-label="Close">${ic('x')}</button></div>
    <div class="actions">
      <button class="act pri" id="aDir">${ic('car')}Directions</button>
      <button class="act" id="aCall" aria-disabled="${tel ? 'false' : 'true'}">${ic('phone')}Call</button>
      <button class="act" id="aWeb" aria-disabled="${web ? 'false' : 'true'}">${ic('globe')}Website</button>
      <button class="act" id="aShare">${ic('share')}Share</button>
    </div>
    ${loading ? '<div class="skel"></div><div class="skel"></div>' : `<div class="card">${rows.join('')}</div>`}`);
  $('#pClose').onclick = () => { haptic(6); closePlace(); };
  $('#aDir').onclick = () => { haptic(10); planRoute(); };
  $('#aCall').onclick = () => { if (tel) location.href = 'tel:' + tel.replace(/\s/g, ''); };
  $('#aWeb').onclick = () => { if (web) window.open(web, '_blank', 'noopener'); };
  $('#aShare').onclick = async () => {
    const url = shareLink(p);
    try { if (navigator.share) await navigator.share({ title: p.name, url }); else { await navigator.clipboard.writeText(url); toast('Link copied'); } } catch (e) {}
  };
}
function closePlace() { S.place = null; S.start = null; clearPin(); clearRoutes(); showHome(); setDetent('peek'); }

/* search box */
const q = $('#q');
let qTimer = 0, qSeq = 0;
q.addEventListener('focus', () => { if (!isDesk()) setDetent('full'); if (!q.value) showHome(); });
q.addEventListener('input', () => {
  const v = q.value.trim(); $('#qClear').hidden = !q.value;
  clearTimeout(qTimer);
  if (v.length < 2) { qSeq++; showHome(); return; }
  qTimer = setTimeout(() => runSearch(v), 350);
});
q.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(qTimer); const v = q.value.trim(); if (v.length > 1) runSearch(v); q.blur(); } if (e.key === 'Escape') { q.value = ''; q.blur(); showHome(); } });
$('#qClear').onclick = () => { q.value = ''; $('#qClear').hidden = true; q.focus(); showHome(); haptic(5); };
async function runSearch(v) {
  const seq = ++qSeq; skeleton();
  try { const list = await photon(v); if (seq === qSeq) showResults(list); }
  catch (e) { if (seq === qSeq) setView('results', '<div class="empty">Search isn’t reachable right now. Check your connection and try again.</div>'); }
}

/* map taps: POIs, routes, traffic dots; long-press drops a pin */
let pressT = 0, popup = null;
async function dropPin(ll) {
  haptic(14);
  const p = { name: 'Dropped pin', sub: '', ll: [ll.lng, ll.lat], cat: '', osm: null, det: {} };
  selectPlace(p, false);
  map.easeTo({ center: p.ll, padding: mapPad(), duration: reduce ? 0 : 500 });
  try { const r = await reverse(p.ll); if (S.place === p) { p.sub = [r.name, r.sub].filter(Boolean).join(', '); showPlace(p); } } catch (e) {}
}
map.on('click', e => {
  if (S.nav) return;
  const ids = ['traffic', 'route-alt'].filter(id => map.getLayer(id));
  const hit = ids.length ? map.queryRenderedFeatures(e.point, { layers: ids })[0] : null;
  if (hit && hit.layer.id === 'route-alt') { selectRoute(hit.properties.i); return; }
  if (hit && hit.layer.id === 'traffic') {
    if (popup) popup.remove();
    popup = new maplibregl.Popup({ closeButton: false, offset: 10 }).setLngLat(e.lngLat).setHTML(`${Math.round(hit.properties.v)} km/h`).addTo(map); haptic(5); return;
  }
  if (S.pickStart) {
    S.pickStart = false; S.start = [e.lngLat.lng, e.lngLat.lat]; haptic(10); toast('Start point set'); planRoute(); return;
  }
  const poi = map.queryRenderedFeatures(e.point).find(f => f.layer.type === 'symbol' && f.properties && (f.properties.name || f.properties['name:latin']));
  if (poi) {
    const ll = poi.geometry.type === 'Point' ? poi.geometry.coordinates : e.lngLat.toArray();
    const p = { name: poi.properties.name || poi.properties['name:latin'], sub: '', ll, cat: cap(String(poi.properties.subclass || poi.properties.class || '').replace(/_/g, ' ')), osm: null, det: {} };
    selectPlace(p, false); map.easeTo({ center: ll, padding: mapPad(), duration: reduce ? 0 : 500 });
    reverse(ll).then(r => { if (S.place === p) { p.sub = [r.name, r.sub].filter(Boolean).join(', '); showPlace(p); } }).catch(() => {});
  } else if (popup) { popup.remove(); popup = null; }
});
map.on('contextmenu', e => { if (!S.nav) dropPin(e.lngLat); });
map.on('touchstart', e => { if (e.points && e.points.length > 1) return; clearTimeout(pressT); pressT = setTimeout(() => { if (!S.nav) dropPin(e.lngLat); }, 650); });
['touchend', 'touchmove', 'dragstart', 'zoomstart', 'rotatestart'].forEach(ev => map.on(ev, () => clearTimeout(pressT)));

/* ---------- routing (Valhalla public server, 1 req/s) ---------- */
const MODE_ICON = { auto: 'car', pedestrian: 'walk', bicycle: 'bike' };
async function fetchRoutes(from, to, mode, alternates) {
  const mk = alt => ({ locations: [{ lat: from[1], lon: from[0], type: 'break' }, { lat: to[1], lon: to[0], type: 'break' }], costing: mode, ...(alt ? { alternates: 2 } : {}), directions_options: { units: 'kilometers', language: LANG } });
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
      mans: (t.legs[0].maneuvers || []).map(m => ({ begin: m.begin_shape_index, text: m.instruction, pre: m.verbal_pre_transition_instruction, post: m.verbal_post_transition_instruction, type: m.type, len: m.length * 1000, time: m.time, street: (m.street_names || [])[0] || '' })),
    };
  });
}
function applyDelays() {
  for (const r of S.routes) r.delay = 0;
  if (S.mode !== 'auto' || !S.tgrid) return;
  for (const r of S.routes) { try { const d = G.trafficDelay(r, S.tgrid); r.delay = d.delay >= 60 ? d.delay : 0; } catch (e) {} }
}
let planTok = 0, segIdx = null;
async function planRoute() {
  const p = S.place; if (!p) return;
  const tok = ++planTok, from = S.start || S.me;
  if (!from) { viewNeedLoc(); startGeo(); return; }
  if (G.haversine(from, p.ll) < 30) { viewHere(); return; }
  viewRoutes(true);
  setDetent('half');
  try {
    const rs = await fetchRoutes(from, p.ll, S.mode, true);
    if (tok !== planTok || S.place !== p || S.nav) return;
    S.routes = rs; S.ri = 0; applyDelays(); drawRoutes(true); viewRoutes(false); fitRoutes();
  } catch (e) { if (tok === planTok) viewRouteError(); }
}
function backBtn() { return `<button class="back" id="rBack">${ic('back')}${esc(S.place.name)}</button>`; }
function viewNeedLoc() {
  setView('needLoc', `${backBtn()}<div class="big-msg"><h3>Where are you starting?</h3><p>Allow location to route from where you are, or choose a start point on the map.</p>
    <button class="go" id="useLoc" style="background:var(--accent)">Use my location</button><button class="ghost" id="pickStart">Choose start on map</button></div>`);
  $('#rBack').onclick = () => showPlace(S.place);
  $('#useLoc').onclick = () => { S.wantFollow = false; startGeo(); toast('Waiting for your location…'); };
  $('#pickStart').onclick = () => { S.pickStart = true; setDetent('peek'); toast('Tap the map to set your start'); };
}
function viewHere() {
  setView('here', `${backBtn()}<div class="big-msg"><h3>You’re already here</h3><p>The start and destination are less than 30 m apart.</p><button class="ghost" id="pickStart">Choose another start</button></div>`);
  $('#rBack').onclick = () => showPlace(S.place);
  $('#pickStart').onclick = () => { S.pickStart = true; setDetent('peek'); toast('Tap the map to set your start'); };
}
function viewRouteError() {
  setView('rerr', `${backBtn()}<div class="big-msg"><h3>Couldn’t find a route</h3><p>The routing server may be busy, or this trip isn’t possible for this travel mode.</p><button class="go" id="retry" style="background:var(--accent)">Try again</button></div>`);
  $('#rBack').onclick = () => showPlace(S.place);
  $('#retry').onclick = planRoute;
}
function viewRoutes(loading) {
  const p = S.place, fromTxt = S.start ? 'Start pin' : 'My Location';
  const fastest = S.routes.length ? Math.min(...S.routes.map(r => r.time + r.delay)) : 0;
  const opts = loading ? '<div class="skel"></div><div class="skel"></div>' : `<div class="routes">${S.routes.map((r, i) => {
    const tot = r.time + r.delay, arr = G.fmtClock(new Date(Date.now() + tot * 1000));
    const tag = tot === fastest ? '<div class="tag">Fastest</div>' : `<div class="m">+${Math.max(1, Math.round((tot - fastest) / 60))} min</div>`;
    return `<div class="ropt ${i === S.ri ? 'on' : ''}" data-i="${i}" style="animation-delay:${i * 60}ms"><div><div class="t">${G.fmtDur(tot)}</div><div class="m">${G.fmtDist(r.dist)} · arrive ${arr}${r.delay ? ` · <span style="color:#ff9500">+${Math.round(r.delay / 60)} min traffic</span>` : ''}</div></div>${tag}</div>`;
  }).join('')}</div>`;
  setView('routes', `${backBtn()}
    <div class="fromto"><b>${fromTxt}</b> → <b>${esc(p.name)}</b></div>
    <div id="segMode"></div>
    ${opts}
    ${loading ? '' : `<button class="go" id="goBtn">Go</button><button class="ghost" id="stepsBtn">Steps</button><div id="steps"></div>
    <div class="note">Times use typical speeds${S.mode === 'auto' ? ', plus an experimental delay estimate from live NDW sensors on Dutch motorways' : ''}. Routing by the public Valhalla demo server.</div>`}`);
  $('#rBack').onclick = () => { clearRoutes(); showPlace(p); };
  segIdx = createSeg($('#segMode'), [{ v: 'auto', html: ic('car'), label: 'Drive' }, { v: 'pedestrian', html: ic('walk'), label: 'Walk' }, { v: 'bicycle', html: ic('bike'), label: 'Cycle' }], S.mode, segIdx, v => { S.mode = v; store.set('mode', v); planRoute(); });
  content.querySelectorAll('.ropt').forEach(n => n.onclick = () => selectRoute(+n.dataset.i));
  if (!loading) {
    $('#goBtn').onclick = () => { haptic(14); startNav(); };
    $('#stepsBtn').onclick = () => {
      const box = $('#steps'); if (box.innerHTML) { box.innerHTML = ''; return; }
      box.innerHTML = '<ul class="steps">' + S.routes[S.ri].mans.map(m => `<li>${esc(m.text)}<span>${G.fmtDist(m.len)}</span></li>`).join('') + '</ul>';
    };
  }
}
function selectRoute(i) {
  i = +i; if (!S.routes[i] || i === S.ri) return; S.ri = i; haptic(8);
  drawRoutes(false); content.querySelectorAll('.ropt').forEach(n => n.classList.toggle('on', +n.dataset.i === i));
  const st = $('#steps'); if (st && st.innerHTML) $('#stepsBtn').click(), $('#stepsBtn').click();
}
function routeFC(activeOnly) {
  const feats = S.routes.map((r, i) => ({ type: 'Feature', properties: { i, active: i === S.ri }, geometry: { type: 'LineString', coordinates: r.coords } }));
  feats.sort((a, b) => (a.properties.active ? 1 : 0) - (b.properties.active ? 1 : 0));
  return { type: 'FeatureCollection', features: activeOnly ? feats.filter(f => f.properties.active) : feats };
}
let drawTok = 0;
function drawRoutes(animate) {
  const full = routeFC(false), tok = ++drawTok;
  if (!animate || reduce) { setSrc('routes', full); return; }
  const act = full.features[full.features.length - 1], rest = full.features.slice(0, -1), n = act.geometry.coordinates.length, t0 = performance.now();
  (function step(now) {
    if (tok !== drawTok) return;
    const k = Math.min(1, (now - t0) / 800), e = 1 - Math.pow(1 - k, 3), cut = Math.max(2, Math.floor(n * e));
    setSrc('routes', { type: 'FeatureCollection', features: [...rest, { ...act, geometry: { type: 'LineString', coordinates: act.geometry.coordinates.slice(0, cut) } }] });
    if (k < 1) requestAnimationFrame(step); else setSrc('routes', full);
  })(t0);
}
function clearRoutes() { drawTok++; planTok++; S.routes = []; S.ri = 0; setSrc('routes', EMPTY); }
function fitRoutes() {
  const pts = S.routes[S.ri].coords, b = pts.reduce((a, c) => a.extend(c), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: mapPad(), duration: reduce ? 0 : 900, maxZoom: 17 });
}

/* ---------- turn-by-turn navigation ---------- */
const ARROW_ROT = { 1: 0, 2: 0, 3: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 35, 10: 90, 11: 135, 12: 180, 13: -180, 14: -135, 15: -90, 16: -35, 17: 0, 18: 45, 19: -45, 20: 45, 21: -45, 22: 0, 23: 30, 24: -30, 25: 0, 37: 20, 38: -20 };
function maneuverIcon(m) {
  const box = $('#navIcon');
  if (m.type === 4 || m.type === 5 || m.type === 6) { box.innerHTML = '<span style="font-size:28px">🏁</span>'; return; }
  if (m.type >= 26 && m.type <= 27) { box.innerHTML = '<span style="font-size:30px">⟳</span>'; return; }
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
  document.body.classList.add('navmode'); sheet.classList.add('gone'); clearTimeout(pressT);
  $('#navTop').hidden = false; $('#navBottom').hidden = false; $('#speedo').hidden = false; $('#pop').hidden = true;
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
  $('#navTop').hidden = true; $('#navBottom').hidden = true; $('#speedo').hidden = true;
  setFollow(1); S.follow = S.me ? 1 : 0;
  map.easeTo({ center: S.me || map.getCenter(), pitch: 0, bearing: 0, zoom: 15.5, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 700 });
  if (S.place) { clearPin(); setPin(S.place.ll); }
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
  $('#navDist').textContent = G.fmtDist(dTo);
  $('#navText').textContent = m.text || '';
  if (n.mi !== mi) { n.mi = mi; maneuverIcon(m); const ic0 = $('#navIcon'); ic0.style.transform = 'scale(1.18)'; setTimeout(() => ic0.style.transform = '', 220); haptic(12); }
  const thr = S.mode === 'auto' ? 220 : 70;
  if (dTo < thr && !n.spoken.has(mi)) { n.spoken.add(mi); speak(m.pre || m.text); }
  $('#nbEta').textContent = G.fmtClock(new Date(Date.now() + remT * 1000));
  $('#nbMin').textContent = Math.max(1, Math.round(remT / 60));
  $('#nbKm').textContent = rem < 950 ? Math.round(rem) + ' m' : (rem / 1000).toFixed(rem < 10000 ? 1 : 0);
  if (rem < 25) { n.arrived = true; speak('You have arrived.'); haptic([30, 60, 30]); setTimeout(() => endNav('You’ve arrived'), 1800); }
}
async function reroute() {
  const n = S.nav; if (!n) return;
  n.lastReroute = Date.now(); toast('Rerouting…', 2000);
  try {
    const rs = await fetchRoutes(S.me, S.place.ll, S.mode, false);
    if (!S.nav) return;
    applyDelaysFor(rs);
    S.routes = rs; S.ri = 0; n.route = rs[0]; n.idx = 0; n.off = 0; n.mi = -1; n.spoken = new Set(); drawRoutes(false);
  } catch (e) { toast('Couldn’t reroute'); }
}
function applyDelaysFor(rs) { if (S.mode !== 'auto' || !S.tgrid) return; for (const r of rs) { try { const d = G.trafficDelay(r, S.tgrid); r.delay = d.delay >= 60 ? d.delay : 0; } catch (e) {} } }
function updateVoiceBtn() { const b = $('#nbVoice'); b.classList.toggle('off', !S.voice); b.innerHTML = ic(S.voice ? 'sound' : 'mute'); }
$('#nbVoice').onclick = () => { S.voice = !S.voice; store.set('voice', S.voice); if (!S.voice) try { speechSynthesis.cancel(); } catch (e) {} updateVoiceBtn(); haptic(6); };
$('#nbEnd').onclick = () => { haptic(12); endNav(); };
function startSim() {
  const r = S.nav.route; let d = 0;
  S.sim = setInterval(() => {
    d = Math.min(r.dist, d + 22);
    const a = G.pointAt(r.coords, r.cum, d), b = G.pointAt(r.coords, r.cum, Math.min(r.dist, d + 8));
    const hd = G.bearingBetween(a.p, b.p);
    onPos({ coords: { latitude: a.p[1], longitude: a.p[0], accuracy: 5, heading: hd, speed: 22 }, timestamp: Date.now() });
  }, 1000);
}

/* ---------- boot ---------- */
if (!SIM) { /* no fake position outside demo mode */ }
showHome();
if ('serviceWorker' in navigator) { /* intentionally no service worker: always load fresh map code */ }
