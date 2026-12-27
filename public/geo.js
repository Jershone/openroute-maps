/* Pure geometry + formatting helpers (no DOM). Works in browsers and in Node for tests. */
(function (root) {
  'use strict';
  const R = 6371008.8;
  const rad = d => d * Math.PI / 180;
  const deg = r => r * 180 / Math.PI;

  function haversine(a, b) {
    const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function decode6(str) {
    let i = 0, lat = 0, lon = 0;
    const out = [];
    while (i < str.length) {
      for (let k = 0; k < 2; k++) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
        const d = (res & 1) ? ~(res >> 1) : (res >> 1);
        if (k === 0) lat += d; else lon += d;
      }
      out.push([lon / 1e6, lat / 1e6]);
    }
    return out;
  }

  function cumulative(coords) {
    const c = [0];
    for (let i = 1; i < coords.length; i++) c.push(c[i - 1] + haversine(coords[i - 1], coords[i]));
    return c;
  }

  function snap(coords, cum, pt, from, win) {
    from = from || 0; win = win || 90;
    const best = { d: Infinity, i: Math.min(from, Math.max(0, coords.length - 2)), t: 0, along: 0 };
    if (coords.length < 2) return best;
    const kx = Math.cos(rad(pt[1])) * 111320, ky = 110540;
    const start = Math.max(0, from - 2), end = Math.min(coords.length - 1, from + win);
    for (let i = start; i < end; i++) {
      const ax = (coords[i][0] - pt[0]) * kx, ay = (coords[i][1] - pt[1]) * ky;
      const bx = (coords[i + 1][0] - pt[0]) * kx, by = (coords[i + 1][1] - pt[1]) * ky;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best.d) { best.d = d; best.i = i; best.t = t; }
    }
    best.along = cum[best.i] + best.t * (cum[best.i + 1] - cum[best.i]);
    return best;
  }

  function pointAt(coords, cum, dist) {
    if (dist <= 0) return { p: coords[0], i: 0 };
    if (dist >= cum[cum.length - 1]) return { p: coords[coords.length - 1], i: coords.length - 2 };
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= dist) lo = m; else hi = m; }
    const t = (dist - cum[lo]) / ((cum[lo + 1] - cum[lo]) || 1);
    return { p: [coords[lo][0] + (coords[lo + 1][0] - coords[lo][0]) * t, coords[lo][1] + (coords[lo + 1][1] - coords[lo][1]) * t], i: lo };
  }

  function bearingBetween(a, b) {
    const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
    const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }

  function angleDiff(a, b) { return ((b - a + 540) % 360) - 180; }
  function lerpAngle(a, b, k) { return (a + angleDiff(a, b) * k + 360) % 360; }

  function circle(center, radiusM, steps) {
    steps = steps || 48;
    const ring = [];
    const kx = Math.cos(rad(center[1])) * 111320, ky = 110540;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * 2 * Math.PI;
      ring.push([center[0] + Math.cos(a) * radiusM / kx, center[1] + Math.sin(a) * radiusM / ky]);
    }
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
  }

  function fmtDist(m) {
    if (m < 950) return (m < 100 ? Math.round(m / 5) * 5 : Math.round(m / 10) * 10) + ' m';
    const km = m / 1000;
    return (km < 10 ? km.toFixed(1) : Math.round(km)) + ' km';
  }

  function fmtDur(s) {
    const m = Math.round(s / 60);
    if (m < 1) return '<1 min';
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60), r = m % 60;
    return r ? h + ' h ' + r + ' min' : h + ' h';
  }

  function fmtClock(d) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function buildGrid(points) {
    const g = new Map();
    for (const p of points) {
      const k = Math.floor(p[0] * 100) + ',' + Math.floor(p[1] * 100);
      let a = g.get(k); if (!a) { a = []; g.set(k, a); }
      a.push(p);
    }
    return g;
  }

  function nearestSensor(grid, pt, maxM) {
    const cx = Math.floor(pt[0] * 100), cy = Math.floor(pt[1] * 100);
    const kx = Math.cos(rad(pt[1])) * 111320, ky = 110540;
    let best = null, bd = maxM;
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
      const a = grid.get(x + ',' + y); if (!a) continue;
      for (const s of a) { const d = Math.hypot((s[0] - pt[0]) * kx, (s[1] - pt[1]) * ky); if (d < bd) { bd = d; best = s; } }
    }
    return best;
  }

  /* Estimated extra seconds caused by slow sensors along a route.
     route: {coords, cum, dist, mans:[{begin, len(m), time(s)}]}; grid from buildGrid([[lon,lat,kmh],...]) */
  function trafficDelay(route, grid, opt) {
    opt = opt || {};
    const step = 100, maxM = opt.maxM || 60, carry = opt.carry || 500;
    let delay = 0, hits = 0, lastV = null, lastAt = -1e9, mi = 0;
    for (let d = step / 2; d < route.dist; d += step) {
      const q = pointAt(route.coords, route.cum, d);
      while (mi + 1 < route.mans.length && route.mans[mi + 1].begin <= q.i) mi++;
      const s = nearestSensor(grid, q.p, maxM);
      let v = null;
      if (s) { v = s[2]; lastV = v; lastAt = d; hits++; }
      else if (lastV != null && d - lastAt <= carry) v = lastV;
      if (v == null) continue;
      const m = route.mans[mi];
      const free = m && m.time > 0 ? (m.len / m.time) * 3.6 : 0;
      if (free >= 30 && v >= 3 && v < free * 0.75) delay += step * (1 / (v / 3.6) - 1 / (free / 3.6));
    }
    return { delay, hits };
  }

  const api = { haversine, decode6, cumulative, snap, pointAt, bearingBetween, angleDiff, lerpAngle, circle, fmtDist, fmtDur, fmtClock, buildGrid, nearestSensor, trafficDelay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Geo = api;
})(typeof self !== 'undefined' ? self : this);
