// Safe Raahi main map page.
//
// Performance notes (these were the causes of the old lag):
//  * One GPS watch. Location is published to Firebase on a fixed 4 s heartbeat, not on every GPS fix.
//  * Firebase listens with child_added/changed/removed instead of re-reading the whole /vehicles list on every change.
//  * Proximity maths and DOM updates run once per second, not on every database event.
//  * The map only pans when the position really moved, and stops following once the user drags the map.
//  * Leaflet, face-api and Firestore are loaded on demand.
(function () {
  'use strict';

  const { $, toast, getSetting, loadScript } = SR;

  const ALERT_KM = 1;        // warn when another vehicle is closer than this
  const SHOW_KM = 2;         // show other vehicles on the map within this distance
  const STALE_MS = 20000;    // ignore vehicles that have not updated for this long
  const HEARTBEAT_MS = 4000; // how often our own position is published
  const DEFAULT_CENTER = { lat: 28.6139, lng: 77.2090 };

  const vehicleNumber = localStorage.getItem('vehicleNumber');
  const vehicleType = localStorage.getItem('vehicleType');

  // ---------- State ----------
  let db = null;
  let map = null;
  let myMarker = null;
  let me = null;               // { lat, lng } of the latest real GPS fix
  let myAccuracy = null;
  let lastFix = null;          // { lat, lng, t } used for fallback speed
  let following = true;
  let lastPanAt = 0;
  let lastPannedTo = null;
  let breakdown = false;
  let serverOffset = 0;
  let publishedOnce = false;
  let loadingHidden = false;
  const vehicles = new Map();  // id -> { data, marker }
  const speedLog = [];         // recent speeds, used by the dashcam to tell a crash from a bump
  const iconCache = {};
  let myHeading = null;        // { deg, t } direction I am travelling in
  let headRef = null;          // last point used to work out the heading from movement
  let mySpeedKmh = 0;

  // ---------- Small utils ----------
  function distanceKm(a, b) {
    const toRad = (x) => (x * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  const fmtDist = (km) => (km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km');

  function setStatus(kind, text) {
    const dot = $('statusDot');
    dot.className = 'dot' + (kind ? ' ' + kind : '');
    $('statusLabel').textContent = text;
  }

  function hideLoading() {
    if (loadingHidden) return;
    loadingHidden = true;
    $('loadingScreen').classList.add('done');
  }

  // ---------- Marker icons (small HTML badges, no image downloads) ----------
  const VEHICLE_ICONS = { car: 'car', bus: 'bus', truck: 'truck', bike: 'bike', breakdown: 'wrench' };
  function badgeHtml(type, color, light, tag, rot) {
    return '<span style="background:' + color + ';color:' + (light ? '#2b1a00' : '#031318') + '">' +
      SR.icon(VEHICLE_ICONS[type] || 'car', 22) + '</span>' +
      (rot === null || rot === undefined ? '' : '<i class="veh-dir" style="transform:rotate(' + rot + 'deg)">' + SR.icon('arrowUp', 12) + '</i>') +
      (tag ? '<em class="veh-tag">' + tag + '</em>' : '');
  }
  function makeMarker(type, color, light, lngLat, title, tag, rot) {
    const el = document.createElement('div');
    el.className = 'veh-icon';
    el.dataset.look = type + color + (tag || '') + rot;
    el.innerHTML = badgeHtml(type, color, light, tag, rot);
    if (title) el.title = title;
    return new maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(map);
  }
  function restyleMarker(marker, type, color, light, tag, rot) {
    const el = marker.getElement();
    const look = type + color + (tag || '') + rot;
    if (el.dataset.look !== look) {
      el.dataset.look = look;
      el.innerHTML = badgeHtml(type, color, light, tag, rot);
    }
  }

  // ---------- Map (MapLibre GL + OpenFreeMap, no API key or billing needed) ----------
  function createMap(center) {
    map = SRMap.create('map', { center: [center.lng, center.lat], zoom: 16 });

    myMarker = makeMarker(vehicleType, '#22e0ea', false, [center.lng, center.lat], vehicleNumber);
    myMarker.getElement().style.zIndex = 5;

    // Stop following when the user moves the map by hand
    map.on('dragstart', () => {
      following = false;
      $('recenterBtn').classList.remove('hidden');
    });

    map.on('error', (e) => { if (e && e.error) console.warn('Map error', e.error.message || e.error); });
    setupLayerPicker();
  }

  // Satellite / terrain / dark picker
  function setupLayerPicker() {
    const panel = $('layerPanel');
    const paint = (mode) => {
      panel.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    };
    paint(SRMap.getMode());
    $('layerBtn').addEventListener('click', () => panel.classList.toggle('hidden'));
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (!b) return;
      const apply = () => { paint(SRMap.setMode(map, b.dataset.mode)); panel.classList.add('hidden'); };
      if (map.isStyleLoaded()) apply(); else map.once('idle', apply);
    });
    map.on('click', () => panel.classList.add('hidden'));
  }
  // ---------- GPS ----------
  function onPosition(pos) {
    const c = pos.coords;
    myAccuracy = c.accuracy;
    const next = { lat: c.latitude, lng: c.longitude };
    const now = Date.now();

    // Speed: prefer the device-reported value (m/s), else derive from two fixes
    let kmh = null;
    if (typeof c.speed === 'number' && !isNaN(c.speed)) {
      kmh = c.speed * 3.6;
    } else if (lastFix && c.accuracy < 50) {
      const dt = (now - lastFix.t) / 3600000;
      if (dt > 0.5 / 3600) kmh = distanceKm(lastFix, next) / dt;
    }
    if (kmh !== null) $('speedVal').textContent = kmh < 3 ? '0' : String(Math.round(kmh));
    mySpeedKmh = kmh === null ? mySpeedKmh : (kmh < 3 ? 0 : kmh);
    // Heading: the device value while moving, else the direction of travel between two points >= 8 m apart
    if (typeof c.heading === 'number' && !isNaN(c.heading) && (c.speed || 0) >= 1.5) {
      myHeading = { deg: c.heading, t: now }; headRef = next;
    } else if (!headRef) {
      headRef = next;
    } else if (c.accuracy <= 40 && distanceKm(headRef, next) * 1000 >= 8) {
      myHeading = { deg: SRRoad.bearing(headRef, next), t: now }; headRef = next;
    }
    lastFix = { lat: next.lat, lng: next.lng, t: now };
    if (kmh !== null) { speedLog.push({ t: now, kmh }); if (speedLog.length > 20) speedLog.shift(); }

    const first = !me;
    me = next;

    const navActive = !!(window.SRNav && window.SRNav.active());
    if (map) {
      myMarker.setLngLat([me.lng, me.lat]);
      if (first) {
        map.jumpTo({ center: [me.lng, me.lat] });
        lastPannedTo = me;
      } else if (!navActive && following && now - lastPanAt > 1000 &&
        (!lastPannedTo || distanceKm(lastPannedTo, me) > 0.003)) {
        // Normal driving (no trip): gentle follow, navigation drives its own camera
        map.easeTo({ center: [me.lng, me.lat], duration: 700 });
        lastPanAt = now;
        lastPannedTo = me;
      }
    }

    if (first) {
      $('loadingText').textContent = 'Loading map...';
      setStatus('ok', 'GPS connected');
      maybeReady();
      publish();
    }

    SRRoad.update(me);
    if (window.SRNav) window.SRNav.onPosition(me, { heading: c.heading, speed: c.speed });
  }

  // Small API used by navigation.js
  window.SRApp = {
    getMap: () => map,
    getMe: () => me,
    isFollowing: () => following,
    // Highest speed (km/h) in the last few seconds
    recentSpeedKmh: (ms) => speedLog.filter((s) => Date.now() - s.t <= (ms || 6000)).reduce((m, s) => Math.max(m, s.kmh), 0),
    follow() {
      following = true;
      lastPannedTo = null;
      $('recenterBtn').classList.add('hidden');
    }
  };

  function onGpsError(err) {
    console.warn('Geolocation error', err);
    if (err.code === 1) {
      setStatus('bad', 'GPS permission denied');
      $('loadingText').textContent = 'Location permission is needed to show nearby vehicles.';
      toast('Please allow location access and reload the page.', 'error', 6000);
    } else {
      setStatus('bad', 'Waiting for GPS...');
    }
    // Still show the map so the user can use the rest of the app
    setTimeout(() => {
      if (!me && map) hideLoading();
    }, 4000);
  }

  function startGps() {
    if (!navigator.geolocation) {
      setStatus('bad', 'GPS not supported');
      toast('This device does not support GPS.', 'error');
      return;
    }
    navigator.geolocation.watchPosition(onPosition, onGpsError, {
      enableHighAccuracy: true,
      maximumAge: 2000,
      timeout: 20000
    });
  }

  // ---------- Firebase ----------
  // Heading is trusted for two minutes after the last time we were really moving
  function currentHeading() {
    return myHeading && Date.now() - myHeading.t < 120000 ? myHeading.deg : null;
  }

  function publish() {
    if (!db || !me || !getSetting('autoUpdate')) return;
    const ref = db.ref('vehicles/' + vehicleNumber);
    ref.update({
      location: me,
      vehicleType,
      breakdown,
      heading: currentHeading() === null ? null : Math.round(currentHeading()),
      speed: Math.round(mySpeedKmh),
      timestamp: firebase.database.ServerValue.TIMESTAMP
    }).catch((e) => console.warn('publish failed', e));
    if (!publishedOnce) {
      publishedOnce = true;
      ref.onDisconnect().remove(); // disappear from other drivers' maps when we go offline
    }
  }

  function startFirebase() {
    db = firebase.database();

    db.ref('.info/serverTimeOffset').on('value', (s) => { serverOffset = s.val() || 0; });
    db.ref('.info/connected').on('value', (s) => {
      if (s.val()) setStatus(me ? 'ok' : '', me ? 'Live' : 'Connected');
      else setStatus('bad', 'Offline');
    });

    const vref = db.ref('vehicles');
    const upsert = (snap) => {
      if (snap.key === vehicleNumber) return;
      const entry = vehicles.get(snap.key) || { marker: null };
      entry.data = snap.val();
      vehicles.set(snap.key, entry);
      if (entry.marker && entry.data && entry.data.location) {
        entry.marker.setLngLat([entry.data.location.lng, entry.data.location.lat]);
      }
    };
    vref.on('child_added', upsert);
    vref.on('child_changed', upsert);
    vref.on('child_removed', (snap) => {
      const e = vehicles.get(snap.key);
      if (e && e.marker) e.marker.remove();
      vehicles.delete(snap.key);
    });

    setInterval(publish, HEARTBEAT_MS);
  }

  // ---------- Once-a-second proximity check ----------
  const alertBox = $('alertBox');
  let alertActive = false;
  const COLOR_ALERT = '#ff6b78', COLOR_QUIET = '#7f98a0', COLOR_BREAKDOWN = '#ffb020';

  function tick() {
    if (!me) return;
    const now = Date.now() + serverOffset;
    let nearbyCount = 0;
    let nearest = null; // { id, km, rel }
    const mine = { lat: me.lat, lng: me.lng, heading: currentHeading() };
    const divided = SRRoad.divided();
    const bearing = map ? map.getBearing() : 0;

    vehicles.forEach((entry, id) => {
      const d = entry.data;
      const valid = d && d.location && typeof d.location.lat === 'number' &&
        now - (d.timestamp || 0) <= STALE_MS;

      if (!valid) {
        if (entry.marker) { entry.marker.remove(); entry.marker = null; }
        return;
      }

      const km = distanceKm(me, d.location);

      if (km <= SHOW_KM) {
        nearbyCount++;
        const rel = SRRoad.classify(mine, d, divided);
        entry.rel = rel;
        if (map) {
          const type = d.breakdown ? 'breakdown' : d.vehicleType;
          const color = d.breakdown ? COLOR_BREAKDOWN : (rel.alert ? COLOR_ALERT : COLOR_QUIET);
          const rot = typeof d.heading === 'number' && !d.breakdown && (d.speed === undefined || d.speed >= 5)
            ? Math.round((d.heading - bearing) / 10) * 10 : null;
          // A short tag under the icon says which side the vehicle is on
          const tag = rel.kind === 'breakdown' || rel.kind === 'unknown' ? '' : rel.label;
          if (!entry.marker) {
            entry.marker = makeMarker(type, color, !!d.breakdown, [d.location.lng, d.location.lat],
              id + ' (' + d.vehicleType + ')' + (d.breakdown ? ' - breakdown' : ''), tag, rot);
          } else {
            restyleMarker(entry.marker, type, color, !!d.breakdown, tag, rot);
          }
        }

        // Only vehicles that really matter raise the alert
        if (km <= ALERT_KM && rel.alert) {
          // A breakdown beats a normal vehicle, otherwise the closest wins
          const isB = rel.kind === 'breakdown';
          if (!nearest || (isB && nearest.rel.kind !== 'breakdown') ||
            (isB === (nearest.rel.kind === 'breakdown') && km < nearest.km)) {
            nearest = { id, km, rel };
          }
        }
      } else if (entry.marker) {
        entry.marker.remove();
        entry.marker = null;
      }
    });

    $('nearbyVal').textContent = String(nearbyCount);
    updateAlert(nearest);
  }

  function updateAlert(nearest) {
    if (nearest) {
      const rel = nearest.rel;
      $('alertTitle').textContent = rel.title;
      $('alertSub').textContent = fmtDist(nearest.km) + ' away. ' + rel.tail;
      $('alertIcon').innerHTML = SR.icon(rel.kind === 'breakdown' ? 'wrench' : 'alert', 28);
      alertBox.classList.toggle('warn', rel.kind === 'breakdown');
      if (!alertActive) {
        alertActive = true;
        alertBox.classList.add('active');
        if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) {
          navigator.vibrate([200, 100, 200]);
        }
      }
      if (getSetting('notificationSound')) SR.sound.start('proximity');
    } else if (alertActive) {
      alertActive = false;
      alertBox.classList.remove('active');
      SR.sound.stop();
    }
  }
  // ---------- UI actions ----------
  function setupUI() {
    $('recenterBtn').addEventListener('click', () => {
      following = true;
      $('recenterBtn').classList.add('hidden');
      if (me && map) {
        lastPannedTo = me;
        if (window.SRNav && window.SRNav.active()) window.SRNav.recenter();
        else map.easeTo({ center: [me.lng, me.lat], zoom: 16, duration: 600 });
      }
    });

    // Breakdown lives inside the Emergency sheet now
    const bBtn = $('breakdownBtn');
    bBtn.addEventListener('click', () => {
      breakdown = !breakdown;
      bBtn.setAttribute('aria-pressed', String(breakdown));
      $('breakdownLabel').textContent = breakdown ? 'Breakdown reported. Tap to clear' : 'Report breakdown to nearby drivers';
      $('emBtn').classList.toggle('has-breakdown', breakdown);
      publish();
      toast(breakdown ? 'Breakdown reported. Nearby vehicles will be alerted.' :
        'Breakdown cleared. You are marked as safe.', breakdown ? 'warn' : 'ok');
    });

    // Emergency sheet (call 112, share location, breakdown)
    const sheet = $('sosSheet');
    const closeSheet = () => sheet.classList.add('hidden');
    $('emBtn').addEventListener('click', () => sheet.classList.remove('hidden'));
    $('sosCancel').addEventListener('click', closeSheet);
    sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

    $('sosShare').addEventListener('click', async () => {
      if (!me) return toast('Location not available yet.', 'warn');
      const url = 'https://www.google.com/maps?q=' + me.lat + ',' + me.lng;
      const text = 'Emergency! I need help. Vehicle ' + vehicleNumber + '. My location: ' + url;
      try {
        if (navigator.share) {
          await navigator.share({ title: 'Emergency - Safe Raahi', text });
        } else {
          await navigator.clipboard.writeText(text);
          toast('Location copied. Paste it into a message.', 'ok');
        }
        closeSheet();
      } catch (e) { /* user cancelled */ }
    });

    // Drowsiness camera
    $('camBtn').addEventListener('click', () => window.DrowsyCam && window.DrowsyCam.toggle());
  }

  // ---------- Keep the screen awake while driving ----------
  let wakeLock = null;
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    } catch (e) { /* not critical */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') keepAwake();
  });

  // ---------- Boot ----------
  function maybeReady() {
    if (map && me) hideLoading();
  }

  function boot() {
    setupUI();
    setStatus('', 'Starting...');
    startGps();
    startFirebase();
    keepAwake();
    setInterval(tick, 1000);

    try {
      createMap(me || DEFAULT_CENTER);
      maybeReady();
    } catch (e) {
      console.error(e);
      setStatus('bad', 'Map failed to load');
      toast('Could not load the map.', 'error', 6000);
      hideLoading();
    }

    // Never leave the user on the loading screen forever
    setTimeout(hideLoading, 15000);
  }

  firebase.auth().onAuthStateChanged((user) => {
    if (!user) { location.replace('splash.html'); return; }
    if (!vehicleNumber || !vehicleType) { location.replace('vehicleInput.html'); return; }
    if (!window.__srBooted) { window.__srBooted = true; boot(); }
  });
})();
