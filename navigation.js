// Search -> route preview -> Start -> turn-by-turn navigation.
// Search: Nominatim (OpenStreetMap). Routing: OSRM public server. Both are free and need no key.
(function () {
  'use strict';

  const { $, toast } = SR;

  const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
  const PHOTON = 'https://photon.komoot.io/api/';
  const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
  const ARRIVE_M = 30;       // distance that counts as "reached" for a turn or the destination
  const OFF_ROUTE_M = 70;    // farther than this from the route line means we left it
  const REROUTE_GAP_MS = 12000;
  const RECENT_KEY = 'recentDestinations';

  let route = null;          // the selected OSRM route
  let routes = [];           // all route options shown in the preview, fastest first
  let selected = 0;          // index of the selected option
  let line = [];             // [[lat, lng], ...] full route geometry
  let steps = [];            // OSRM steps of the single leg
  let remainAfter = [];      // remainAfter[i] = metres from maneuver i to the end
  let dest = null;           // { name, lat, lng }
  let stepIdx = 0;           // steps[stepIdx + 1] is the next maneuver
  let navigating = false;
  let routeLayers = [];
  let destMarker = null;
  let lastReroute = 0;
  let offCount = 0;
  let spokenNear = -1;
  let voiceOn = localStorage.getItem('navVoice') !== 'false';
  let searchAbort = null;
  let routeAbort = null;
  let searchTimer = null;
  let roadView = true;       // true: 3D heading-up driving view, false: flat north-up overview
  let heading = 0;           // smoothed travel direction in degrees
  let speedMs = 0;
  let lastHere = null;
  const MAX_STOPS = 3;
  let stops = [];            // stops between the start and the destination, in driving order
  let stopMarkers = [];
  let searchMode = 'dest';   // 'dest' = choosing a destination, 'stop' = choosing a stop to add
  let place = null;          // a place picked from search, waiting for the Directions button
  let travelMode = localStorage.getItem('vehicleType') === 'bike' ? 'bike' : 'car';
  const asList = (v) => (Array.isArray(v) ? v : (v ? [v] : []));

  const map = () => window.SRApp && window.SRApp.getMap();
  const me = () => window.SRApp && window.SRApp.getMe();

  // ---------- Maths ----------
  function distM(a, b) {
    const r = (x) => (x * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 +
      Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  // Quick flat-earth distance, good enough over a few hundred metres
  function nearRouteM(p) {
    const k = Math.cos((p.lat * Math.PI) / 180);
    let best = Infinity;
    for (let i = 0; i < line.length; i++) {
      const dy = (line[i][0] - p.lat) * 111320;
      const dx = (line[i][1] - p.lng) * 111320 * k;
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.max(10, Math.round(m / 10) * 10) + ' m');
  function fmtTime(sec) {
    const min = Math.max(1, Math.round(sec / 60));
    if (min < 60) return min + ' min';
    const h = Math.floor(min / 60);
    return h + ' h ' + (min % 60) + ' min';
  }
  const fmtClock = (secFromNow) => new Date(Date.now() + secFromNow * 1000)
    .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // ---------- Instruction text ----------
  const ARROW_DEG = {
    straight: 0, 'slight right': 45, right: 90, 'sharp right': 135,
    uturn: 180, 'sharp left': -135, left: -90, 'slight left': -45
  };

  function instruction(step) {
    const m = step.maneuver || {};
    const name = step.name ? ' onto ' + step.name : '';
    const on = step.name ? ' on ' + step.name : '';
    const mod = m.modifier || '';
    if (mod === 'uturn') return 'Make a U-turn' + on;
    switch (m.type) {
      case 'depart': return 'Head ' + (mod && mod !== 'straight' ? mod + ' ' : '') + (step.name ? 'on ' + step.name : 'to start');
      case 'arrive': return mod === 'left' ? 'Destination is on the left' : mod === 'right' ? 'Destination is on the right' : 'You have reached your destination';
      case 'turn': return mod === 'straight' ? 'Continue straight' + on : 'Turn ' + mod + name;
      case 'end of road': return 'Turn ' + mod + ' at the end of the road' + name;
      case 'fork': return 'Keep ' + (mod || 'straight') + ' at the fork' + name;
      case 'merge': return 'Merge' + (mod ? ' ' + mod : '') + name;
      case 'on ramp': return 'Take the ramp' + (mod ? ' on the ' + mod : '') + name;
      case 'off ramp': return 'Take the exit' + (mod ? ' on the ' + mod : '') + name;
      case 'roundabout':
      case 'rotary': return 'At the roundabout take exit ' + (m.exit || '') + name;
      case 'roundabout turn': return 'At the roundabout turn ' + mod + name;
      case 'waypoint': return 'You will reach your stop';
      case 'new name':
      case 'continue': return 'Continue' + on;
      default: return (mod && mod !== 'straight' ? 'Go ' + mod : 'Continue') + on;
    }
  }

  function arrowDeg(step) {
    const m = step.maneuver || {};
    if (m.type === 'arrive') return 0;
    return ARROW_DEG[m.modifier] !== undefined ? ARROW_DEG[m.modifier] : 0;
  }

  // ---------- Voice ----------
  function speak(text) {
    if (!voiceOn || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-IN';
      u.rate = 1;
      window.speechSynthesis.speak(u);
    } catch (e) { /* voice is optional */ }
  }

  function paintVoice() {
    $('navVoice').innerHTML = SR.icon(voiceOn ? 'volume' : 'volumeOff', 20);
  }

  // ---------- Search ----------
  function getRecents() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; }
  }
  function addRecent(d) {
    const list = getRecents().filter((r) => !(Math.abs(r.lat - d.lat) < 1e-5 && Math.abs(r.lng - d.lng) < 1e-5));
    list.unshift(d);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
  }

  function openSearch(mode) {
    searchMode = mode === 'stop' ? 'stop' : 'dest';
    const hint = searchMode === 'stop' ? 'Add a stop on the way' : 'Where to? (e.g. Delhi, India Gate)';
    $('searchInput').placeholder = hint;
    $('searchInput').setAttribute('aria-label', hint);
    $('searchPanel').classList.remove('hidden');
    $('searchInput').value = '';
    showRecents();
    setTimeout(() => $('searchInput').focus(), 50);
  }
  function closeSearch() {
    $('searchPanel').classList.add('hidden');
    if (searchAbort) searchAbort.abort();
  }

  function resultsMessage(text) {
    const box = $('searchResults');
    box.textContent = '';
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = text;
    box.appendChild(p);
  }

  function renderSections(sections) {
    const box = $('searchResults');
    box.textContent = '';
    const here = me();
    sections.forEach((sec) => {
      if (!sec.items.length) return;
      if (sec.heading) {
        const h = document.createElement('small');
        h.className = 'results-heading';
        h.textContent = sec.heading;
        box.appendChild(h);
      }
      sec.items.forEach((it) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'result';
        const ico = document.createElement('i');
        ico.innerHTML = SR.icon('pin', 20);
        const txt = document.createElement('span');
        const t = document.createElement('b'); t.textContent = it.name;
        const s = document.createElement('small'); s.textContent = it.sub || '';
        txt.append(t, s);
        b.append(ico, txt);
        if (here) {
          const d = document.createElement('em');
          d.textContent = fmtDist(distM(here, it));
          b.appendChild(d);
        }
        b.addEventListener('click', () => (searchMode === 'stop' ? addStop(it) : showPlace(it)));
        box.appendChild(b);
      });
    });
  }

  function renderResults(items, heading) { renderSections([{ heading, items }]); }

  function showRecents() {
    const r = getRecents();
    if (r.length) renderResults(r, 'Recent');
    else resultsMessage('Type a place, address or landmark.');
  }

  // ---------- Geocoding ----------
  // Photon (OpenStreetMap) gives search-as-you-type suggestions; Nominatim is the fallback.
  async function geocodePhoton(q, signal) {
    const here = me();
    let url = PHOTON + '?limit=8&lang=en&q=' + encodeURIComponent(q);
    if (here) url += '&lat=' + here.lat + '&lon=' + here.lng + '&location_bias_scale=0.4';
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return (data.features || []).map((f) => {
      const p = f.properties || {};
      const c = (f.geometry && f.geometry.coordinates) || [];
      if (typeof c[0] !== 'number' || typeof c[1] !== 'number') return null;
      const street = [p.housenumber, p.street].filter(Boolean).join(' ');
      const name = p.name || street || p.city || p.county || p.state || 'Place';
      const parts = [];
      [p.name ? street : '', p.district || p.locality, p.city, p.state, p.country].forEach((x) => {
        if (x && x !== name && parts.indexOf(x) < 0) parts.push(x);
      });
      return { name: name.trim(), sub: parts.slice(0, 3).join(', '), lat: c[1], lng: c[0] };
    }).filter(Boolean);
  }

  async function geocodeNominatim(q, signal) {
    const here = me();
    let url = NOMINATIM + '?format=jsonv2&limit=8&q=' + encodeURIComponent(q);
    if (here) url += '&viewbox=' + [here.lng - 2, here.lat + 2, here.lng + 2, here.lat - 2].join(',');
    const res = await fetch(url, { signal, headers: { 'Accept-Language': 'en' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.map((d) => {
      const parts = (d.display_name || '').split(',');
      return { name: (d.name || parts[0] || 'Place').trim(), sub: parts.slice(1, 4).join(',').trim(), lat: parseFloat(d.lat), lng: parseFloat(d.lon) };
    });
  }

  async function geocode(q, signal) {
    try {
      const r = await geocodePhoton(q, signal);
      if (r.length) return r;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
    }
    return geocodeNominatim(q, signal);
  }

  // ---------- Typo correction ("dhli" -> "Delhi") ----------
  // Edit distance that also counts swapped neighbours (dehli -> delhi) as one mistake
  function editDistance(a, b) {
    const m = a.length, n = b.length;
    const d = [];
    for (let i = 0; i <= m; i++) { d[i] = [i]; }
    for (let j = 0; j <= n; j++) { d[0][j] = j; }
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
      }
    }
    return d[m][n];
  }

  // Closest known place names. d = 0 means what was typed is already the start of a real name.
  function suggestNames(q) {
    const names = window.SR_PLACES || [];
    const s = q.toLowerCase().trim().replace(/\s+/g, ' ');
    if (s.length < 3) return [];
    const limit = s.length <= 3 ? 1 : 2 + (s.length > 7 ? 1 : 0);
    const out = [];
    names.forEach((n, idx) => {
      const l = n.toLowerCase();
      let d = editDistance(s, l);
      for (let k = -1; k <= 1; k++) {
        const len = s.length + k;
        if (len >= 2 && len < l.length) d = Math.min(d, editDistance(s, l.slice(0, len)));
      }
      if (d <= limit) out.push({ name: n, d, idx });
    });
    out.sort((x, y) => x.d - y.d || x.idx - y.idx);
    return out.slice(0, 3);
  }

  async function search(q) {
    if (searchAbort) searchAbort.abort();
    searchAbort = new AbortController();
    const signal = searchAbort.signal;
    resultsMessage('Searching...');
    const fix = suggestNames(q)[0];
    const useFix = !!(fix && fix.d > 0);
    try {
      const [main, alt] = await Promise.all([
        geocode(q, signal),
        useFix ? geocode(fix.name, signal).catch((e) => { if (e.name === 'AbortError') throw e; return []; }) : Promise.resolve([])
      ]);
      const seen = new Set();
      const uniq = (list) => list.filter((it) => {
        const k = it.name.toLowerCase() + '|' + Math.round(it.lat * 500) + '|' + Math.round(it.lng * 500);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const sections = [];
      if (useFix) sections.push({ heading: 'Did you mean ' + fix.name + '?', items: uniq(alt).slice(0, 4) });
      sections.push({ heading: useFix ? 'Other matches' : null, items: uniq(main) });
      if (!sections.some((s) => s.items.length)) return resultsMessage('No places found. Try a different spelling.');
      renderSections(sections);
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.error(e);
      resultsMessage('Search failed. Check your internet connection.');
    }
  }
  // Turn a place name (from voice or text) into coordinates. Tries a corrected spelling if needed.
  async function resolvePlace(name) {
    let list = await geocode(name).catch(() => []);
    if (!list.length) {
      const fix = suggestNames(name)[0];
      if (fix) list = await geocode(fix.name).catch(() => []);
    }
    return list[0] || null;
  }

  // ---------- Route drawing (MapLibre GeoJSON layers) ----------
  function routeData() {
    return {
      type: 'FeatureCollection',
      features: routes.map((r, i) => ({
        type: 'Feature',
        properties: { idx: i, selected: i === selected },
        geometry: r.geometry
      }))
    };
  }

  // Slow stretches of the selected route, drawn on top in yellow / orange / red (TomTom live traffic)
  function trafficData() {
    const feats = [];
    const r = routes[selected];
    const secs = r && r.extra && r.extra.trafficSections;
    if (secs && r.geometry) {
      const c = r.geometry.coordinates;
      secs.forEach((s) => {
        const part = c.slice(s.start, s.end + 1);
        if (part.length > 1) feats.push({ type: 'Feature', properties: { mag: s.mag }, geometry: { type: 'LineString', coordinates: part } });
      });
    }
    return { type: 'FeatureCollection', features: feats };
  }

  // Create the route sources and layers once; later only the data changes
  function ensureRouteLayers() {
    const m = map();
    if (m.getSource('routes')) return;
    m.addSource('routes', { type: 'geojson', data: routeData() });
    m.addSource('traffic', { type: 'geojson', data: trafficData() });
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    const before = m.getLayer('l-road') ? 'l-road' : undefined;
    m.addLayer({ id: 'route-alt-c', type: 'line', source: 'routes', filter: ['==', ['get', 'selected'], false], layout: round, paint: { 'line-color': '#031318', 'line-width': 12, 'line-opacity': 0.9 } }, before);
    m.addLayer({ id: 'route-alt', type: 'line', source: 'routes', filter: ['==', ['get', 'selected'], false], layout: round, paint: { 'line-color': '#86aab1', 'line-width': 7 } }, before);
    m.addLayer({ id: 'route-c', type: 'line', source: 'routes', filter: ['==', ['get', 'selected'], true], layout: round, paint: { 'line-color': '#031318', 'line-width': 13, 'line-opacity': 0.9 } }, before);
    m.addLayer({ id: 'route', type: 'line', source: 'routes', filter: ['==', ['get', 'selected'], true], layout: round, paint: { 'line-color': '#22e0ea', 'line-width': 8 } }, before);
    m.addLayer({
      id: 'route-traffic', type: 'line', source: 'traffic', layout: round,
      paint: { 'line-color': ['match', ['get', 'mag'], 1, '#ffd24d', 2, '#ff9f1c', 3, '#ff4d5e', 4, '#b3122a', '#ff9f1c'], 'line-width': 8 }
    }, before);
    ['route-alt-c', 'route-alt'].forEach((id) => {
      m.on('click', id, (e) => { if (e.features && e.features[0]) selectRoute(e.features[0].properties.idx); });
      m.on('mouseenter', id, () => { m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', id, () => { m.getCanvas().style.cursor = ''; });
    });
  }

  function setDestMarker(d) {
    if (destMarker) { destMarker.remove(); destMarker = null; }
    const m = map();
    if (!d || !m) return;
    const el = document.createElement('div');
    el.className = 'veh-icon';
    el.innerHTML = '<span style="background:#2ee59d;color:#031318">' + SR.icon('flag', 22) + '</span>';
    el.title = d.name;
    destMarker = new maplibregl.Marker({ element: el }).setLngLat([d.lng, d.lat]).addTo(m);
  }

  function clearRoute() {
    const m = map();
    setDestMarker(null);
    route = null; routes = []; selected = 0; line = []; steps = []; remainAfter = [];
    stops = []; drawStopMarkers();
    if (m && m.getSource('routes')) { m.getSource('routes').setData(routeData()); m.getSource('traffic').setData(trafficData()); }
  }

  function drawRoute() {
    const m = map();
    ensureRouteLayers();
    m.getSource('routes').setData(routeData());
    m.getSource('traffic').setData(trafficData());
    if (!destMarker) setDestMarker(dest);
  }

  // OSRM: free backup router, used when our own routing server is not reachable (no live traffic)
  async function fetchOsrm(from, to, via, withAlternatives, signal) {
    const pts = [from].concat(asList(via), [to]).map((p) => p.lng + ',' + p.lat).join(';');
    const url = OSRM + pts + '?overview=full&geometries=geojson&steps=true&alternatives=' + (withAlternatives ? '3' : 'false');
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.code !== 'Ok' || !data.routes || !data.routes.length) throw new Error(data.code || 'No route');
    return data.routes;
  }

  // Main router: TomTom through our server (live traffic). Falls back to OSRM.
  async function fetchRoute(from, to, withAlternatives, via) {
    if (routeAbort) routeAbort.abort();
    routeAbort = new AbortController();
    const signal = routeAbort.signal;
    const timer = setTimeout(() => routeAbort.abort(), 30000);
    try {
      try {
        const q = new URLSearchParams({
          from: from.lat + ',' + from.lng,
          to: to.lat + ',' + to.lng,
          vehicle: travelMode,
          alternatives: withAlternatives && !asList(via).length ? '2' : '0'
        });
        if (asList(via).length) q.set('via', asList(via).map((p) => p.lat + ',' + p.lng).join(';'));
        const res = await SR.apiFetch('/api/route?' + q.toString(), { signal });
        if (res.ok) {
          const data = await res.json();
          if (data.routes && data.routes.length) return data.routes;
        }
      } catch (e) {
        if (e.name === 'AbortError') throw e;
      }
      return await fetchOsrm(from, to, via, withAlternatives && !asList(via).length, signal);
    } finally {
      clearTimeout(timer);
    }
  }

  function applyRoute(r) {
    route = r;
    line = r.geometry.coordinates.map((c) => [c[1], c[0]]);
    const all = (r.legs || []).reduce((a, l) => a.concat(l.steps || []), []);
    steps = all.map((s, i) => (i < all.length - 1 && s.maneuver && s.maneuver.type === 'arrive'
      ? Object.assign({}, s, { maneuver: Object.assign({}, s.maneuver, { type: 'waypoint' }) }) : s));
    remainAfter = new Array(steps.length).fill(0);
    let sum = 0;
    for (let i = steps.length - 1; i >= 0; i--) { sum += steps[i].distance; remainAfter[i] = sum; }
    stepIdx = 0;
    offCount = 0;
    spokenNear = -1;
    drawRoute();
  }

  // ---------- Cards: keep the map buttons clear of whatever card or header is showing ----------
  function syncCards() {
    const card = ['routeCard', 'placeCard'].map($).find((c) => !c.classList.contains('hidden'));
    const dirs = $('dirsPanel');
    const dirsOn = !dirs.classList.contains('hidden');
    const s = document.body.style;
    s.setProperty('--route-top', card ? (card.offsetHeight + 98) + 'px' : '0px');
    s.setProperty('--dirs-h', dirsOn ? dirs.offsetHeight + 'px' : '0px');
    document.body.classList.toggle('has-route', !!card);
    document.body.classList.toggle('has-dirs', dirsOn);
  }

  // ---------- A place picked from search: show it first, directions come when asked ----------
  function showPlace(d) {
    closeSearch();
    addRecent(d);
    if (navigating) return; // a trip is running: use Add stop instead
    clearRoute();
    dest = null;
    place = d;
    setDestMarker(d);
    const here = me();
    $('placeTitle').textContent = d.name;
    $('placeSub').textContent = [d.sub, here ? fmtDist(distM(here, d)) + ' away' : ''].filter(Boolean).join('  |  ');
    $('dirsPanel').classList.add('hidden');
    $('routeCard').classList.add('hidden');
    $('placeCard').classList.remove('hidden');
    syncCards();
    const m = map();
    if (m) m.easeTo({ center: [d.lng, d.lat], zoom: Math.max(m.getZoom(), 14), pitch: 0, bearing: 0, offset: [0, -110], duration: 800 });
  }

  function closePlace() {
    place = null;
    setDestMarker(null);
    $('placeCard').classList.add('hidden');
    syncCards();
  }

  async function startDirections() {
    const d = place;
    const here = me();
    if (!d) return;
    if (!here) return toast('Waiting for your GPS location. Try again in a moment.', 'warn');
    const btn = $('placeDirections');
    btn.disabled = true;
    try {
      previewRoutes(d, await fetchRoute(here, d, true), 0, false);
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error(e);
        toast('Could not find a driving route to that place.', 'error', 4500);
      }
    } finally {
      btn.disabled = false;
    }
  }

  // Show route options on the map (used by Directions, by stops and by the AI assistant)
  function previewRoutes(d, list, pick, keepStops, mode) {
    if (mode) travelMode = mode === 'bike' ? 'bike' : 'car';
    if (!keepStops) stops = [];
    place = null;
    dest = d;
    routes = list.slice().sort((x, y) => x.duration - y.duration).slice(0, 3);
    selected = Math.min(Math.max(pick || 0, 0), routes.length - 1);
    applyRoute(routes[selected]);
    showPreview();
    const bounds = new maplibregl.LngLatBounds();
    routes.forEach((r) => r.geometry.coordinates.forEach((c) => bounds.extend(c)));
    map().fitBounds(bounds, {
      padding: { top: $('dirsPanel').offsetHeight + 40, bottom: $('routeCard').offsetHeight + 110, left: 30, right: 30 },
      maxZoom: 17, pitch: 0, bearing: 0, duration: 900
    });
  }

  // ---------- Header: from, stops, to, car or bike (like Google Maps) ----------
  function drawStopMarkers() {
    stopMarkers.forEach((m) => m.remove());
    stopMarkers = [];
    const m = map();
    if (!m) return;
    stops.forEach((s, i) => {
      const el = document.createElement('div');
      el.className = 'stop-pin';
      el.textContent = String(i + 1);
      el.title = s.name;
      stopMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([s.lng, s.lat]).addTo(m));
    });
  }

  function renderDirs() {
    $('dirsTo').textContent = dest ? dest.name : '';
    const box = $('dirsStops');
    box.textContent = '';
    stops.forEach((s, i) => {
      const row = document.createElement('div');
      row.className = 'dirs-row stop';
      const num = document.createElement('span');
      num.className = 'stop-n';
      num.textContent = String(i + 1);
      const txt = document.createElement('span');
      txt.className = 'txt';
      txt.textContent = s.name;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'x';
      rm.setAttribute('aria-label', 'Remove stop ' + (i + 1) + ': ' + s.name);
      rm.innerHTML = SR.icon('x', 16);
      rm.addEventListener('click', () => removeStop(i));
      row.append(num, txt, rm);
      box.appendChild(row);
    });
    $('routeAddStop').classList.toggle('hidden', stops.length >= MAX_STOPS);
    $('routeAddStopNav').classList.toggle('hidden', !navigating || stops.length >= MAX_STOPS);
    $('modeCar').setAttribute('aria-selected', String(travelMode === 'car'));
    $('modeBike').setAttribute('aria-selected', String(travelMode === 'bike'));
    drawStopMarkers();
    requestAnimationFrame(syncCards);
  }

  // Work out the route again from where the driver is, through the remaining stops
  async function recalc() {
    const here = me();
    if (!here || !dest) return false;
    renderDirs();
    toast('Updating the route...', '', 1500);
    try {
      const list = await fetchRoute(here, dest, !navigating && !stops.length, stops);
      if (navigating) {
        routes = [list[0]];
        selected = 0;
        applyRoute(routes[0]);
        update(here);
        speak('Route updated');
      } else {
        previewRoutes(dest, list, 0, true);
      }
      return true;
    } catch (e) {
      if (e.name !== 'AbortError') toast('Could not find a route for that.', 'error', 4500);
      return false;
    }
  }

  async function addStop(place2) {
    closeSearch();
    if (!dest) return toast('Choose a destination first.', 'warn');
    if (stops.length >= MAX_STOPS) return toast('You can add up to ' + MAX_STOPS + ' stops.', 'warn');
    addRecent(place2);
    stops.push({ name: place2.name, lat: place2.lat, lng: place2.lng });
    if (!(await recalc())) { stops.pop(); renderDirs(); }
  }

  async function removeStop(i) {
    const removed = stops.splice(i, 1)[0];
    if (!(await recalc()) && removed) { stops.splice(i, 0, removed); renderDirs(); }
  }

  async function setMode(mode) {
    if (mode === travelMode || navigating || !dest) return;
    const prev = travelMode;
    travelMode = mode;
    renderDirs();
    if (!(await recalc())) { travelMode = prev; renderDirs(); }
  }

  // A stop on the way was reached while driving
  function onStopReached() {
    const s = stops.shift();
    renderDirs();
    toast('Stop reached' + (s ? ': ' + s.name : ''), 'ok', 3500);
    speak('You have reached your stop');
  }

  function selectRoute(i) {
    if (navigating || !routes[i]) return;
    selected = i;
    applyRoute(routes[i]);
    showPreview();
  }

  // ---------- Route options ----------
  // How busy the road is: compares the time with traffic against free-flowing roads
  function trafficInfo(r) {
    const x = r.extra || {};
    if (x.source !== 'tomtom') return { cls: 't-none', text: 'No live traffic' };
    const base = x.noTrafficSeconds || r.duration;
    const delay = Math.max(x.trafficDelaySeconds || 0, r.duration - base);
    const ratio = base > 0 ? delay / base : 0;
    const extra = delay >= 120 ? ' +' + fmtTime(delay) : '';
    if (ratio < 0.1 || delay < 120) return { cls: 't-clear', text: 'Light traffic' + extra };
    if (ratio < 0.25) return { cls: 't-some', text: 'Moderate traffic' + extra };
    return { cls: 't-heavy', text: 'Heavy traffic' + extra };
  }

  // Road the route spends the most distance on, like "via NH 48"
  function viaName(r) {
    let best = null;
    ((r.legs && r.legs[0] && r.legs[0].steps) || []).forEach((s) => { if (s.name && (!best || s.distance > best.distance)) best = s; });
    return best ? 'via ' + best.name : '';
  }

  function renderOptions() {
    const box = $('routeOptions');
    box.textContent = '';
    box.classList.remove('hidden');
    const fastest = routes[0];
    const shortest = routes.reduce((a, b) => (b.distance < a.distance ? b : a), routes[0]);
    routes.forEach((r, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'route-opt' + (routes.length === 1 ? ' single' : '');
      b.setAttribute('aria-pressed', String(i === selected));
      b.title = viaName(r);
      const time = document.createElement('b');
      time.textContent = fmtTime(r.duration);
      const dist = document.createElement('small');
      dist.textContent = fmtDist(r.distance);
      const ti = trafficInfo(r);
      const tr = document.createElement('small');
      tr.className = 'traffic ' + ti.cls;
      const dot = document.createElement('i');
      dot.className = 'tdot';
      tr.append(dot, document.createTextNode(ti.text));
      const row = document.createElement('div');
      row.className = 'opt-row';
      row.appendChild(dist);
      if (routes.length > 1) {
        const tag = document.createElement('em');
        if (i === 0) tag.textContent = 'Fastest';
        else if (r === shortest && r.distance < fastest.distance) tag.textContent = 'Shorter';
        else tag.textContent = '+' + fmtTime(r.duration - fastest.duration);
        row.appendChild(tag);
      }
      b.append(time, row, tr);
      b.addEventListener('click', () => selectRoute(i));
      box.appendChild(b);
    });
  }

  // ---------- UI states ----------
  function showPreview() {
    $('dirsPanel').classList.remove('hidden');
    $('routeCard').classList.remove('hidden');
    $('placeCard').classList.add('hidden');
    $('routeTitle').textContent = dest.name;
    $('routeMeta').textContent = 'ETA ' + fmtClock(route.duration) + (stops.length ? '  |  ' + stops.length + (stops.length === 1 ? ' stop' : ' stops') : '');
    $('routeStart').classList.remove('hidden');
    $('routeClose').setAttribute('aria-label', 'Close route');
    renderOptions();
    renderDirs();
    $('navBanner').classList.remove('active');
    syncCards();
  }

  function startNav() {
    if (!route) return;
    // Keep only the chosen route while driving
    routes = [route];
    selected = 0;
    drawRoute();
    navigating = true;
    if (window.Dashcam) window.Dashcam.onNavStart();
    lastReroute = Date.now();
    $('dirsPanel').classList.add('hidden');
    $('routeOptions').classList.add('hidden');
    $('routeStart').classList.add('hidden');
    $('routeClose').setAttribute('aria-label', 'End trip');
    renderDirs();
    syncCards();
    $('navBanner').classList.add('active');
    paintVoice();
    window.SRApp.follow();
    const here = me();
    // Start facing along the route
    heading = line.length > 6 ? bearingBetween({ lat: line[0][0], lng: line[0][1] }, { lat: line[6][0], lng: line[6][1] }) : 0;
    roadView = true;
    document.body.classList.add('road-view-on');
    cameraFollow(here, 1400);
    update(here);
    if (steps[0]) speak(instruction(steps[0]) + '. ' + (steps[1] ? 'Then ' + instruction(steps[1]) : ''));
  }

  function stopNav(silent) {
    const wasNavigating = navigating;
    navigating = false;
    if (wasNavigating) { resetCamera(); if (window.Dashcam) window.Dashcam.onNavEnd(); }
    clearRoute();
    dest = null;
    place = null;
    $('dirsPanel').classList.add('hidden');
    $('routeCard').classList.add('hidden');
    $('placeCard').classList.add('hidden');
    $('navBanner').classList.remove('active');
    syncCards();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    if (!silent) toast('Trip ended.', '');
  }

  function arrived() {
    speak('You have reached your destination');
    toast('You have reached your destination.', 'ok', 5000);
    stopNav(true);
  }

  // ---------- Camera: road view (3D, heading up) or overview ----------
  function bearingBetween(a, b) {
    const r = (x) => (x * Math.PI) / 180;
    const y = Math.sin(r(b.lng - a.lng)) * Math.cos(r(b.lat));
    const x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lng - a.lng));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  function easeHeading(target) {
    let d = ((target - heading + 540) % 360) - 180; // shortest turn
    heading = (heading + d * 0.45 + 360) % 360;
  }

  // Zoom out a little at speed so you can see further ahead
  function roadZoom() {
    const kmh = speedMs * 3.6;
    if (kmh > 90) return 16.4;
    if (kmh > 55) return 17;
    if (kmh > 25) return 17.6;
    return 18;
  }

  function cameraFollow(here, duration) {
    const m = map();
    if (!m || !here || !navigating || !window.SRApp.isFollowing()) return;
    const h = m.getContainer().clientHeight || 700;
    if (roadView) {
      m.easeTo({
        center: [here.lng, here.lat],
        zoom: roadZoom(),
        bearing: heading,
        pitch: 62,
        padding: { top: Math.round(h * 0.36), bottom: 0, left: 0, right: 0 },
        duration: duration || 900,
        easing: (t) => t
      });
    } else {
      m.easeTo({
        center: [here.lng, here.lat],
        zoom: 16,
        bearing: 0,
        pitch: 0,
        padding: { top: 0, bottom: 0, left: 0, right: 0 },
        duration: duration || 900,
        easing: (t) => t
      });
    }
  }

  function resetCamera() {
    const m = map();
    document.body.classList.remove('road-view-on');
    if (!m) return;
    m.easeTo({ pitch: 0, bearing: 0, zoom: 16, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 900 });
  }

  function onGps(here, extra) {
    if (!here) return;
    extra = extra || {};
    speedMs = typeof extra.speed === 'number' && !isNaN(extra.speed) ? extra.speed : speedMs * 0.8;
    if (navigating) {
      // Direction of travel: GPS heading when moving, else from the last two fixes
      if (typeof extra.heading === 'number' && !isNaN(extra.heading) && speedMs > 1.5) {
        easeHeading(extra.heading);
      } else if (lastHere && distM(lastHere, here) > 6) {
        easeHeading(bearingBetween(lastHere, here));
      }
      if (!lastHere || distM(lastHere, here) > 3) lastHere = { lat: here.lat, lng: here.lng };
      cameraFollow(here);
    }
    update(here);
  }

  // ---------- Progress while moving ----------
  async function reroute(here) {
    lastReroute = Date.now();
    offCount = 0;
    toast('Off route. Finding a new way...', 'warn', 2500);
    try {
      routes = [(await fetchRoute(here, dest, false, stops))[0]];
      selected = 0;
      applyRoute(routes[0]);
      speak('Route updated');
      update(here);
    } catch (e) {
      if (e.name !== 'AbortError') console.warn('Reroute failed', e);
    }
  }

  function update(here) {
    if (!navigating || !here || !steps.length) return;
    const last = steps.length - 1;

    // Advance past maneuvers we have reached
    while (stepIdx + 1 < last) {
      const st = steps[stepIdx + 1];
      const l = st.maneuver.location;
      if (distM(here, { lat: l[1], lng: l[0] }) < ARRIVE_M) {
        stepIdx++;
        if (st.maneuver.type === 'waypoint') onStopReached();
      } else break;
    }

    const next = steps[Math.min(stepIdx + 1, last)];
    const nl = next.maneuver.location;
    const dNext = distM(here, { lat: nl[1], lng: nl[0] });

    if (stepIdx + 1 >= last && dNext < ARRIVE_M) return arrived();

    const remaining = dNext + (remainAfter[Math.min(stepIdx + 1, last)] || 0);
    const secLeft = route.distance > 0 ? route.duration * (Math.max(remaining, 0) / route.distance) : 0;

    // Banner
    $('navDist').textContent = fmtDist(dNext);
    $('navText').textContent = next.maneuver.type === 'waypoint' ? 'Stop: ' + (stops[0] ? stops[0].name : 'your stop') : instruction(next);
    $('navArrow').style.transform = 'rotate(' + arrowDeg(next) + 'deg)';
    $('routeTitle').textContent = dest.name;
    $('routeMeta').textContent = fmtDist(Math.max(remaining, 0)) + '  |  ' + fmtTime(secLeft) + '  |  ETA ' + fmtClock(secLeft);

    // Voice: once when the turn is close
    if (dNext < 250 && spokenNear !== stepIdx) {
      spokenNear = stepIdx;
      speak('In ' + (Math.round(dNext / 10) * 10) + ' meters, ' + instruction(next));
    }

    // Off route check
    if (nearRouteM(here) > OFF_ROUTE_M) {
      offCount++;
      if (offCount >= 3 && Date.now() - lastReroute > REROUTE_GAP_MS) reroute(here);
    } else {
      offCount = 0;
    }
  }

  // ---------- Wiring ----------
  $('searchBtn').addEventListener('click', openSearch);
  $('searchBack').addEventListener('click', closeSearch);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });

  $('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (q.length < 2) { if (searchAbort) searchAbort.abort(); return showRecents(); }
    searchTimer = setTimeout(() => search(q), 350);
  });
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      const q = e.target.value.trim();
      if (q.length >= 2) search(q);
    }
  });

  $('routeStart').addEventListener('click', startNav);
  $('routeAddStop').addEventListener('click', () => openSearch('stop'));
  $('routeAddStopNav').addEventListener('click', () => openSearch('stop'));
  $('routeClose').addEventListener('click', () => stopNav(!navigating));
  $('placeClose').addEventListener('click', closePlace);
  $('placeDirections').addEventListener('click', startDirections);
  $('modeCar').addEventListener('click', () => setMode('car'));
  $('modeBike').addEventListener('click', () => setMode('bike'));
  window.addEventListener('resize', syncCards);
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => syncCards());
    ['routeCard', 'placeCard', 'dirsPanel'].forEach((id) => ro.observe($(id)));
  }
  $('navVoice').addEventListener('click', () => {
    voiceOn = !voiceOn;
    localStorage.setItem('navVoice', String(voiceOn));
    paintVoice();
    if (!voiceOn && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    toast(voiceOn ? 'Voice guidance on' : 'Voice guidance off', '', 1500);
  });
  paintVoice();

  $('navView').addEventListener('click', () => {
    roadView = !roadView;
    document.body.classList.toggle('road-view-on', roadView);
    window.SRApp.follow();
    cameraFollow(me(), 700);
    toast(roadView ? 'Road view' : 'Overview', '', 1200);
  });

  window.SRNav = {
    onPosition: onGps,
    previewRoutes,
    startNav,
    hasDestination: () => !!dest,
    addStopByName: async (name) => {
      const p = await resolvePlace(name);
      if (!p) throw new Error('Could not find "' + name + '".');
      await addStop(p);
    },
    hasPreview: () => !!route && !navigating,
    fetchRoute,
    resolvePlace,
    distM,
    active: () => navigating,
    recenter: () => cameraFollow(me(), 600)
  };
})();
