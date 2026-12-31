// One page for petrol pumps and EV chargers: same map, one list, two tabs.
//   Fuel: OpenStreetMap through the free Overpass API.
//   EV charging: Open Charge Map.
(function () {
  'use strict';
  const { $, toast } = SR;

  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
  ];
  const OCM_KEY = '63cc1875-da77-4189-bdbf-c4d07b9b3a90';
  const MAX_EV_KM = 3000;

  // Slider settings per tab. EV range is logarithmic so 1-100 km stays easy to set but 3000 km is reachable.
  const MODES = {
    fuel: { min: 1, max: 100, value: 10 },
    ev: { min: 0, max: 100, value: 40 }
  };
  const saved = { fuel: MODES.fuel.value, ev: MODES.ev.value };

  let mode = 'fuel';
  let map, layer, user;
  let fuelFilter = 'all';
  const data = { fuel: [], ev: [] };
  let debounce = null;
  let abortCtl = null;
  let requestId = 0;

  // ---------- helpers ----------
  function distanceKm(a, b) {
    const r = (x) => (x * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 +
      Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  function message(text) {
    const list = $('stationList');
    list.textContent = '';
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = text;
    list.appendChild(p);
  }
  function skeleton() {
    const list = $('stationList');
    list.textContent = '';
    for (let i = 0; i < 3; i++) { const s = document.createElement('div'); s.className = 'skeleton'; list.appendChild(s); }
  }
  function pill(text, cls) {
    const s = document.createElement('span');
    s.className = 'pill' + (cls ? ' ' + cls : '');
    s.textContent = text;
    return s;
  }
  function navLink(lat, lng, name) {
    const go = document.createElement('a');
    go.className = 'go';
    go.innerHTML = SR.icon('nav', 20);
    go.setAttribute('aria-label', 'Navigate to ' + name);
    go.target = '_blank';
    go.rel = 'noopener';
    go.href = 'https://www.google.com/maps/dir/?api=1&destination=' + lat + ',' + lng;
    go.addEventListener('click', (e) => e.stopPropagation());
    return go;
  }

  function rangeKm() {
    const v = Number($('rangeSlider').value);
    if (mode === 'fuel') return v;
    const km = Math.pow(MAX_EV_KM, v / 100);
    if (km < 50) return Math.max(1, Math.round(km));
    if (km < 200) return Math.round(km / 5) * 5;
    if (km < 1000) return Math.round(km / 10) * 10;
    return Math.min(MAX_EV_KM, Math.round(km / 50) * 50);
  }

  // ---------- Fuel (Overpass) ----------
  const isYes = (v) => v === 'yes' || v === 'true' || v === '1';

  function toFuelStation(el) {
    const lat = el.lat !== undefined ? el.lat : el.center && el.center.lat;
    const lng = el.lon !== undefined ? el.lon : el.center && el.center.lon;
    if (typeof lat !== 'number' || typeof lng !== 'number') return null;
    const t = el.tags || {};
    const keys = Object.keys(t);
    const fuels = [];
    if (keys.some((k) => /^fuel:(octane_\d+|petrol|gasoline)/.test(k) && isYes(t[k]))) fuels.push('petrol');
    if (keys.some((k) => /^fuel:(diesel|HGV_diesel)/.test(k) && isYes(t[k]))) fuels.push('diesel');
    if (isYes(t['fuel:cng'])) fuels.push('cng');
    if (isYes(t['fuel:lpg'])) fuels.push('lpg');
    const address = [t['addr:housenumber'], t['addr:street'], t['addr:suburb'] || t['addr:city'] || t['addr:town']].filter(Boolean).join(', ');
    return {
      name: t.name || t.brand || t.operator || 'Fuel station',
      brand: t.brand && t.brand !== t.name ? t.brand : '',
      address, hours: t.opening_hours || '', open247: t.opening_hours === '24/7',
      fuels, lat, lng, km: distanceKm(user, { lat, lng })
    };
  }
  const FUEL_LABEL = { petrol: 'Petrol', diesel: 'Diesel', cng: 'CNG', lpg: 'LPG' };
  const fuelMatches = (s) => fuelFilter === 'all' ? true : fuelFilter === '247' ? s.open247 : s.fuels.includes(fuelFilter);

  async function overpass(query, signal) {
    let lastErr;
    for (const url of OVERPASS) {
      // Each server gets 12 seconds, then the next one is tried (the free servers are sometimes slow)
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      const onAbort = () => ctl.abort();
      signal.addEventListener('abort', onAbort);
      try {
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query), signal: ctl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } catch (e) {
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        lastErr = e;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
    }
    throw lastErr;
  }

  async function loadFuel(id, signal) {
    const r = rangeKm() * 1000;
    const q = '[out:json][timeout:25];(node["amenity"="fuel"](around:' + r + ',' + user.lat + ',' + user.lng + ');' +
      'way["amenity"="fuel"](around:' + r + ',' + user.lat + ',' + user.lng + '););out center 400;';
    const d = await overpass(q, signal);
    if (id !== requestId) return;
    data.fuel = (d.elements || []).map(toFuelStation).filter(Boolean).sort((a, b) => a.km - b.km);
  }

  function renderFuel() {
    const list = $('stationList');
    list.textContent = '';
    layer.clearLayers();
    const stations = data.fuel.filter(fuelMatches).slice(0, 60);
    $('countLabel').textContent = stations.length ? stations.length + ' found' : '';
    if (!stations.length) {
      return message(fuelFilter === 'all'
        ? 'No fuel stations found in this range. Try increasing it.'
        : 'No stations with this filter. Filters only match stations that list fuel details on OpenStreetMap, so try "All".');
    }
    const points = [[user.lat, user.lng]];
    stations.forEach((s, i) => {
      const dot = L.circleMarker([s.lat, s.lng], {
        radius: i === 0 ? 10 : 8, color: '#031318', weight: 2, fillColor: i === 0 ? '#2ee59d' : '#ffb020', fillOpacity: 1
      }).addTo(layer);
      const pop = document.createElement('div');
      const b = document.createElement('b'); b.textContent = s.name;
      pop.append(b, document.createElement('br'), document.createTextNode(s.km.toFixed(1) + ' km away'));
      dot.bindPopup(pop);
      points.push([s.lat, s.lng]);

      const card = document.createElement('div');
      card.className = 'station';
      const h = document.createElement('h3'); h.textContent = s.name;
      const addr = document.createElement('p'); addr.textContent = s.address || s.brand || 'No address on map data';
      const meta = document.createElement('div'); meta.className = 'meta';
      if (i === 0) meta.appendChild(pill('Nearest', 'ok'));
      meta.appendChild(pill(s.km < 1 ? Math.round(s.km * 1000) + ' m' : s.km.toFixed(1) + ' km'));
      s.fuels.forEach((f) => meta.appendChild(pill(FUEL_LABEL[f])));
      if (s.open247) meta.appendChild(pill('Open 24/7', 'ok'));
      else if (s.hours) meta.appendChild(pill(s.hours.length > 28 ? s.hours.slice(0, 26) + '...' : s.hours));
      card.append(h, addr, meta, navLink(s.lat, s.lng, s.name));
      card.addEventListener('click', () => { map.setView([s.lat, s.lng], 16); dot.openPopup(); });
      list.appendChild(card);
    });
    if (points.length > 1) map.fitBounds(points, { padding: [40, 40], maxZoom: 15 });
  }

  // ---------- EV charging (Open Charge Map) ----------
  const isFast = (s) => (s.Connections || []).some((c) => c.Level && c.Level.IsFastChargeCapable);

  async function loadEv(id, signal) {
    const url = 'https://api.openchargemap.io/v3/poi/?output=json&latitude=' + user.lat + '&longitude=' + user.lng +
      '&distance=' + rangeKm() + '&distanceunit=KM&maxresults=50&compact=true&verbose=false&key=' + OCM_KEY;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    if (id !== requestId) return;
    data.ev = Array.isArray(d) ? d : [];
  }

  function renderEv() {
    const fastOnly = $('fastChargerFilter').checked;
    const stations = fastOnly ? data.ev.filter(isFast) : data.ev;
    const list = $('stationList');
    list.textContent = '';
    layer.clearLayers();
    $('countLabel').textContent = stations.length ? stations.length + ' found' : '';
    if (!stations.length) return message('No charging stations found in this range.');

    const points = [[user.lat, user.lng]];
    stations.forEach((s) => {
      const a = s.AddressInfo || {};
      if (typeof a.Latitude !== 'number' || typeof a.Longitude !== 'number') return;
      const name = a.Title || 'Unnamed station';
      const km = typeof a.Distance === 'number' ? a.Distance : 0;
      const fast = isFast(s);
      const status = (s.StatusType && s.StatusType.Title) || 'Status unknown';
      const operational = s.StatusType && s.StatusType.IsOperational;

      const dot = L.circleMarker([a.Latitude, a.Longitude], {
        radius: 8, color: '#031318', weight: 2, fillColor: fast ? '#22e0ea' : '#2ee59d', fillOpacity: 1
      }).addTo(layer);
      const pop = document.createElement('div');
      const b = document.createElement('b'); b.textContent = name;
      pop.append(b, document.createElement('br'), document.createTextNode(km.toFixed(1) + ' km, ' + status));
      dot.bindPopup(pop);
      points.push([a.Latitude, a.Longitude]);

      const card = document.createElement('div');
      card.className = 'station';
      card.dataset.km = km;
      const h = document.createElement('h3'); h.textContent = name;
      const addr = document.createElement('p'); addr.textContent = [a.AddressLine1, a.Town].filter(Boolean).join(', ');
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.append(pill(km.toFixed(1) + ' km'), pill(fast ? 'Fast charge' : 'Standard'),
        pill(status, operational === true ? 'ok' : operational === false ? 'bad' : ''));
      card.append(h, addr, meta, navLink(a.Latitude, a.Longitude, name));
      card.addEventListener('click', () => { map.setView([a.Latitude, a.Longitude], 16); dot.openPopup(); });
      list.appendChild(card);
    });
    [...list.children].sort((x, y) => x.dataset.km - y.dataset.km).forEach((c) => list.appendChild(c));
    if (points.length > 1) map.fitBounds(points, { padding: [40, 40], maxZoom: 15 });
  }

  // ---------- shared flow ----------
  function render() { if (mode === 'fuel') renderFuel(); else renderEv(); }

  async function fetchStations() {
    if (!map) return;
    const id = ++requestId;
    if (abortCtl) abortCtl.abort();
    abortCtl = new AbortController();
    skeleton();
    try {
      if (mode === 'fuel') await loadFuel(id, abortCtl.signal); else await loadEv(id, abortCtl.signal);
      if (id !== requestId) return;
      render();
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.error(e);
      message(mode === 'fuel' ? 'Could not load fuel stations. Check your connection and try again.'
        : 'Could not load charging stations. Check your connection and try again.');
      toast('Failed to load stations.', 'error');
    }
  }

  function applyMode(next) {
    saved[mode] = $('rangeSlider').value;
    mode = next;
    localStorage.setItem('stationsTab', mode);
    const m = MODES[mode];
    const s = $('rangeSlider');
    s.min = m.min; s.max = m.max; s.value = saved[mode];
    $('rangeValue').textContent = rangeKm() + ' km';
    $('tabFuel').setAttribute('aria-selected', String(mode === 'fuel'));
    $('tabEv').setAttribute('aria-selected', String(mode === 'ev'));
    $('fuelChips').classList.toggle('hidden', mode !== 'fuel');
    $('evFilters').classList.toggle('hidden', mode !== 'ev');
    $('countLabel').textContent = '';
    if (layer) layer.clearLayers();
    fetchStations();
  }

  function init(lat, lng) {
    user = { lat, lng };
    map = L.map('map', { zoomControl: false }).setView([lat, lng], 13);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    SR.addBaseLayer(map);
    layer = L.layerGroup().addTo(map);
    L.circleMarker([lat, lng], { radius: 9, color: '#031318', weight: 3, fillColor: '#22e0ea', fillOpacity: 1 })
      .addTo(map).bindPopup('You are here');
    fetchStations();
  }

  $('tabFuel').addEventListener('click', () => { if (mode !== 'fuel') applyMode('fuel'); });
  $('tabEv').addEventListener('click', () => { if (mode !== 'ev') applyMode('ev'); });

  $('rangeSlider').addEventListener('input', () => {
    $('rangeValue').textContent = rangeKm() + ' km';
    clearTimeout(debounce);
    debounce = setTimeout(fetchStations, 450);
  });
  // These filters work on data we already have
  $('fuelChips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    fuelFilter = b.dataset.f;
    $('fuelChips').querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === b)));
    if (map && mode === 'fuel') renderFuel();
  });
  $('fastChargerFilter').addEventListener('change', () => { if (map && mode === 'ev') renderEv(); });

  // Start on the tab used last time, or the one in the link (stations.html#ev)
  const startTab = location.hash === '#ev' ? 'ev' : location.hash === '#fuel' ? 'fuel' : (localStorage.getItem('stationsTab') || 'fuel');
  if (startTab === 'ev') {
    mode = 'ev';
    const s = $('rangeSlider');
    s.min = MODES.ev.min; s.max = MODES.ev.max; s.value = MODES.ev.value;
    $('tabFuel').setAttribute('aria-selected', 'false');
    $('tabEv').setAttribute('aria-selected', 'true');
    $('fuelChips').classList.add('hidden');
    $('evFilters').classList.remove('hidden');
  }
  $('rangeValue').textContent = rangeKm() + ' km';

  if (!navigator.geolocation) {
    message('This device does not support location.');
  } else {
    navigator.geolocation.getCurrentPosition(
      (pos) => init(pos.coords.latitude, pos.coords.longitude),
      () => { message('Location access is needed to find stations near you.'); toast('Please allow location access.', 'error'); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  }
})();
