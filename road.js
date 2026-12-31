// Safe Raahi: which side is another vehicle on, and is there a divider between us?
//
// classify() is a pure function (no browser needed), so it can be tested on its own.
// The divider check reads OpenStreetMap through the free Overpass API:
//   * a road mapped as one-way (or tagged dual_carriageway / motorway) has its own carriageway,
//     so traffic coming the other way is on a separate road behind a divider.
//   * a normal two-way road has no divider, so oncoming vehicles share the road with us.
//   * if the data is missing we assume NO divider (a false warning is safer than a missed one).
(function (root) {
  'use strict';

  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;

  function bearing(a, b) {
    const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
      Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  function angleDiff(a, b) { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
  function distM(a, b) {
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  const MOVING_KMH = 5;       // slower than this counts as stopped
  const SAME_MAX = 60;        // heading difference (degrees) up to this is "same direction"
  const OPPOSITE_MIN = 120;   // heading difference from this up is "opposite direction"
  const SEPARATE_ROAD_M = 50; // an oncoming vehicle this far sideways is on another road
  const CROSS_ALERT_M = 300;  // crossing traffic only matters when this close

  // me:    { lat, lng, heading (deg or null) }
  // other: { location: {lat,lng}, heading, speed (km/h), breakdown }
  // divided: true (divider), false (no divider), null (unknown)
  // Returns { kind, place, alert, label, title, tail }
  function classify(me, other, divided) {
    const loc = other.location;
    const m = distM(me, loc);
    if (other.breakdown) {
      return { kind: 'breakdown', place: '', alert: true, label: 'Breakdown', title: 'Breakdown vehicle nearby', tail: 'Slow down and stay alert.' };
    }
    const known = typeof other.speed === 'number';
    if (known && other.speed < MOVING_KMH) {
      return { kind: 'stopped', place: '', alert: false, label: 'Stopped', title: '', tail: '' };
    }
    const oh = typeof other.heading === 'number' ? other.heading : null;
    const brgTo = bearing(me, loc);
    if (oh === null) {
      return { kind: 'unknown', place: '', alert: true, label: 'Moving', title: 'Vehicle nearby', tail: 'Slow down and stay alert.' };
    }

    // I am stopped (no heading): warn about anything that is driving towards me
    if (typeof me.heading !== 'number') {
      const toward = angleDiff(oh, bearing(loc, me)) < 60;
      return toward
        ? { kind: 'approaching', place: '', alert: true, label: 'Coming towards you', title: 'Vehicle approaching', tail: 'Slow down and stay alert.' }
        : { kind: 'away', place: '', alert: false, label: 'Moving away', title: '', tail: '' };
    }

    const diff = angleDiff(me.heading, oh);
    const rel = angleDiff(me.heading, brgTo);
    const ahead = rel < 90;
    const place = ahead ? 'ahead' : 'behind';
    const lateral = m * Math.sin(rad(rel));

    if (diff <= SAME_MAX) {
      return { kind: 'same', place, alert: true, label: 'Same direction, ' + place,
        title: ahead ? 'Vehicle ahead, same direction' : 'Vehicle behind you, same direction', tail: 'Slow down and stay alert.' };
    }
    if (diff >= OPPOSITE_MIN) {
      if (lateral > SEPARATE_ROAD_M) {
        return { kind: 'opposite', place, alert: false, label: 'Opposite side, other road', title: '', tail: '' };
      }
      if (divided === true) {
        return { kind: 'opposite', place, alert: false, label: 'Opposite side, divider', title: '', tail: '' };
      }
      if (!ahead) { // already passed us
        return { kind: 'opposite', place, alert: false, label: 'Opposite side, passed', title: '', tail: '' };
      }
      return { kind: 'opposite', place, alert: true, label: divided === false ? 'Opposite side, no divider' : 'Opposite side',
        title: 'Oncoming vehicle, no divider', tail: 'Keep left and slow down.' };
    }
    return { kind: 'cross', place, alert: m <= CROSS_ALERT_M, label: 'Crossing', title: 'Crossing vehicle', tail: 'Slow down at the junction.' };
  }

  // ---------- Divider lookup (OpenStreetMap) ----------
  const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const CAR_ROADS = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road)(_link)?$/;
  const info = { divided: null, name: '', at: null, t: 0 };
  let busy = false;
  let nextTry = 0;
  let epIndex = 0;

  function distToWayM(p, geom) {
    const k = Math.cos(rad(p.lat)) * 111320;
    let best = Infinity;
    for (let i = 0; i < geom.length - 1; i++) {
      const ax = (geom[i].lon - p.lng) * k, ay = (geom[i].lat - p.lat) * 110540;
      const bx = (geom[i + 1].lon - p.lng) * k, by = (geom[i + 1].lat - p.lat) * 110540;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return best;
  }

  function isDivided(tags) {
    const ow = tags.oneway;
    return ow === 'yes' || ow === 'true' || ow === '1' || ow === '-1' ||
      tags.dual_carriageway === 'yes' || /^motorway/.test(tags.highway || '') || tags.junction === 'roundabout';
  }

  // Pick the road we are on from an Overpass answer
  function readRoad(json, p) {
    let best = null;
    (json.elements || []).forEach((w) => {
      if (!w.tags || !w.geometry || !CAR_ROADS.test(w.tags.highway || '')) return;
      const d = distToWayM(p, w.geometry);
      if (!best || d < best.d) best = { d, tags: w.tags };
    });
    if (!best || best.d > 30) return { divided: null, name: '' };
    return { divided: isDivided(best.tags), name: best.tags.name || best.tags.ref || '' };
  }

  function update(p) {
    const now = Date.now();
    if (!p || busy || now < nextTry || typeof fetch !== 'function') return;
    if (info.at && distM(info.at, p) < 120 && now - info.t < 120000) return;
    busy = true;
    const q = '[out:json][timeout:8];way(around:35,' + p.lat.toFixed(6) + ',' + p.lng.toFixed(6) + ')["highway"];out tags geom;';
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctl && ctl.abort(), 10000);
    fetch(ENDPOINTS[epIndex % ENDPOINTS.length] + '?data=' + encodeURIComponent(q), ctl ? { signal: ctl.signal } : {})
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((j) => {
        const r = readRoad(j, p);
        info.divided = r.divided; info.name = r.name; info.at = { lat: p.lat, lng: p.lng }; info.t = Date.now();
      })
      .catch(() => { epIndex++; nextTry = Date.now() + 30000; })
      .finally(() => { clearTimeout(timer); busy = false; });
  }

  root.SRRoad = {
    classify, bearing, angleDiff, distM, update, readRoad, isDivided,
    // Divider state of the road we are on right now (true / false / null = unknown)
    divided: () => (info.at && Date.now() - info.t < 300000 ? info.divided : null),
    roadName: () => info.name
  };
})(typeof window !== 'undefined' ? window : globalThis);
