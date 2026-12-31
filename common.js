// Shared helpers used by every page.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function toast(message, type, ms) {
    let box = $('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .25s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 260);
    }, ms || 3200);
  }

  const loaded = {};
  function loadScript(src) {
    if (loaded[src]) return loaded[src];
    loaded[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => { delete loaded[src]; reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(s);
    });
    return loaded[src];
  }

  // Settings stored in localStorage with defaults
  const DEFAULTS = { notificationSound: true, autoUpdate: true, language: 'en' };
  function getSetting(name) {
    const raw = localStorage.getItem('setting:' + name);
    if (raw === null) return DEFAULTS[name];
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return raw;
  }
  function setSetting(name, value) {
    localStorage.setItem('setting:' + name, String(value));
  }

  function friendlyAuthError(err) {
    const map = {
      'auth/invalid-email': 'That email address does not look right.',
      'auth/user-disabled': 'This account has been disabled.',
      'auth/user-not-found': 'Invalid email or password.',
      'auth/wrong-password': 'Invalid email or password.',
      'auth/invalid-credential': 'Invalid email or password.',
      'auth/invalid-login-credentials': 'Invalid email or password.',
      'auth/email-already-in-use': 'An account with this email already exists.',
      'auth/weak-password': 'Password must be at least 6 characters.',
      'auth/too-many-requests': 'Too many attempts. Please wait a minute and try again.',
      'auth/network-request-failed': 'No internet connection.',
      'auth/popup-closed-by-user': 'Sign-in window was closed.',
      'auth/popup-blocked': 'Popup was blocked. Allow popups and try again.',
      'auth/operation-not-allowed': 'This sign-in method is not enabled yet.',
      'auth/account-exists-with-different-credential': 'This email is already registered with another sign-in method.'
    };
    return (err && map[err.code]) || (err && err.message) || 'Something went wrong. Please try again.';
  }

  function setLoading(btn, on) {
    btn.disabled = !!on;
    btn.classList.toggle('loading', !!on);
  }

  // fetch() for our own /api endpoints: sends the signed-in user's token so the server can check it
  async function apiFetch(path, options) {
    const opts = Object.assign({}, options);
    opts.headers = Object.assign({}, opts.headers);
    try {
      const u = window.firebase && firebase.auth().currentUser;
      if (u && u.getIdToken) opts.headers.Authorization = 'Bearer ' + (await u.getIdToken());
    } catch (e) { /* the server will answer 401 if a token was required */ }
    return fetch(path, opts);
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('service-worker.js').catch(() => {});
    });
  }

  // ---------- Alarm sounds (generated in code, so no audio files are downloaded) ----------
  const sound = (function () {
    let ctx = null;
    let timer = null;
    let kind = null;

    function context() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      return ctx;
    }
    // One short beep with a soft attack and release so it does not click
    function beep(freq, ms, volume) {
      const c = context();
      if (!c || c.state === 'suspended') return;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'square';
      o.frequency.value = freq;
      const t = c.currentTime;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(volume, t + 0.01);
      g.gain.setValueAtTime(volume, t + ms / 1000 - 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.connect(g);
      g.connect(c.destination);
      o.start(t);
      o.stop(t + ms / 1000 + 0.02);
    }
    const PATTERNS = {
      // vehicle close: two calm tones every 1.2 s
      proximity: { every: 1200, play() { beep(880, 180, 0.18); setTimeout(() => beep(660, 180, 0.18), 230); } },
      // drowsy driver: loud fast alternating tones
      drowsy: { every: 600, play() { beep(1200, 220, 0.35); setTimeout(() => beep(800, 220, 0.35), 260); } }
    };
    return {
      // Browsers only allow sound after a tap. Call this from the first user gesture.
      unlock() { const c = context(); if (c && c.state === 'suspended') c.resume().catch(() => {}); },
      start(name) {
        if (kind === name) return;
        this.stop();
        const p = PATTERNS[name];
        if (!p) return;
        kind = name;
        this.unlock();
        p.play();
        timer = setInterval(p.play, p.every);
      },
      stop() { clearInterval(timer); timer = null; kind = null; },
      isOn: () => kind !== null
    };
  })();
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
    window.addEventListener(ev, () => sound.unlock(), { once: true, passive: true }));

  // ---------- Map tiles ----------
  // OpenStreetMap (no API key, no billing). Each tile is darkened ONCE on a canvas and then cached
  // by the browser, so panning and zooming cost nothing extra. A CSS filter on the whole map
  // re-runs on the GPU every frame and was one cause of lag on weaker phones.
  const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  function addBaseLayer(map) {
    const Dark = L.GridLayer.extend({
      createTile: function (coords, done) {
        const size = this.getTileSize();
        const canvas = document.createElement('canvas');
        canvas.width = size.x;
        canvas.height = size.y;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function () {
          try {
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, size.x, size.y);
            const frame = ctx.getImageData(0, 0, size.x, size.y);
            const d = frame.data;
            for (let i = 0; i < d.length; i += 4) {
              // invert, then rotate hue by 180deg so water stays blue and parks stay green
              const r = 255 - d[i], g = 255 - d[i + 1], b = 255 - d[i + 2];
              const R = -0.574 * r + 1.43 * g + 0.144 * b;
              const G = 0.426 * r + 0.43 * g + 0.144 * b;
              const B = 0.426 * r + 1.43 * g - 0.856 * b;
              // dim a little and push toward the app's teal
              d[i] = Math.max(0, Math.min(255, R * 0.78));
              d[i + 1] = Math.max(0, Math.min(255, G * 0.92));
              d[i + 2] = Math.max(0, Math.min(255, B * 0.98));
            }
            ctx.putImageData(frame, 0, 0);
          } catch (e) { /* canvas blocked: show the normal tile */ }
          done(null, canvas);
        };
        img.onerror = function () { done(null, canvas); };
        img.src = TILE_URL.replace('{z}', coords.z).replace('{x}', coords.x).replace('{y}', coords.y);
        return canvas;
      }
    });
    const dark = new Dark({
      maxZoom: 19,
      keepBuffer: 2,
      updateWhenZooming: false,
      attribution: ATTRIBUTION
    });
    const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const layers = {
      dark: dark,
      satellite: L.layerGroup([
        L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 17, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }),
        L.tileLayer(ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 17 })
      ]),
      terrain: L.tileLayer(ESRI + 'World_Topo_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 17, attribution: 'Map &copy; Esri' })
    };
    let current = localStorage.getItem('mapMode');
    if (!layers[current]) current = 'dark';
    layers[current].addTo(map);

    // Small Dark / Satellite / Terrain switch in the top-right corner of the map
    const Switch = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        const box = L.DomUtil.create('div', 'map-switch');
        const labels = { dark: 'Dark', satellite: 'Satellite', terrain: 'Terrain' };
        Object.keys(labels).forEach(function (mode) {
          const b = L.DomUtil.create('button', '', box);
          b.type = 'button';
          b.textContent = labels[mode];
          b.setAttribute('aria-pressed', String(mode === current));
          L.DomEvent.on(b, 'click', function (e) {
            L.DomEvent.stop(e);
            if (mode === current) return;
            map.removeLayer(layers[current]);
            current = mode;
            layers[current].addTo(map);
            localStorage.setItem('mapMode', mode);
            box.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
          });
        });
        L.DomEvent.disableClickPropagation(box);
        return box;
      }
    });
    new Switch().addTo(map);
    return layers[current];
  }

  // ---------- SVG icons (replace emoji everywhere) ----------
  const ICONS = {
    alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-6.4 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.4 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="m1 1 22 22"/>',
    fuel: '<path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M3 21h12"/><path d="M7 7h4"/><path d="M14 10h2a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 3 0V9l-3-3"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    sos: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="4"/><path d="m4.93 4.93 4.24 4.24"/><path d="m14.83 14.83 4.24 4.24"/><path d="m14.83 9.17 4.24-4.24"/><path d="m4.93 19.07 4.24-4.24"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2.6-.6-.6-2.6z"/>',
    camera: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3z"/>',
    nav: '<path d="m3 11 19-9-9 19-2-8z"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    arrowUp: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volumeOff: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m23 9-6 6"/><path d="m17 9 6 6"/>',
    flag: '<path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    sparkles: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 3v4"/><path d="M21 5h-4"/><path d="M5 17v4"/><path d="M7 19H3"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 19v3"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/>',
    road: '<path d="M8 3 4 21"/><path d="M16 3l4 18"/><path d="M12 4v3"/><path d="M12 10v4"/><path d="M12 17v3"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
    sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
    bus: '<path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/>',
    truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    bike: '<circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/>'
  };

  function icon(name, size, extra) {
    const body = ICONS[name] || '';
    const s = size || 20;
    return '<svg class="svg-ico' + (extra ? ' ' + extra : '') + '" width="' + s + '" height="' + s +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + '</svg>';
  }

  // <i data-icon="alert" data-size="22"></i> becomes an inline SVG
  function hydrateIcons(root) {
    (root || document).querySelectorAll('i[data-icon]').forEach((el) => {
      el.innerHTML = icon(el.dataset.icon, Number(el.dataset.size) || 20);
      el.removeAttribute('data-icon');
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => hydrateIcons());
  else hydrateIcons();

  // ---------- Saved vehicle (remembered per user, so setup happens only once) ----------
  const vehicle = {
    // Make the saved vehicle of this user the active one. Returns true when one exists.
    activate(uid) {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('vehicle:' + uid) || 'null'); } catch (e) { saved = null; }
      if (!saved) {
        // Older installs stored the vehicle without a user id: adopt it for this user
        const n = localStorage.getItem('vehicleNumber');
        const t = localStorage.getItem('vehicleType');
        if (n && t) { saved = { number: n, type: t }; localStorage.setItem('vehicle:' + uid, JSON.stringify(saved)); }
      }
      if (!saved) return false;
      localStorage.setItem('vehicleNumber', saved.number);
      localStorage.setItem('vehicleType', saved.type);
      return true;
    },
    save(uid, number, type) {
      localStorage.setItem('vehicle:' + uid, JSON.stringify({ number, type }));
      localStorage.setItem('vehicleNumber', number);
      localStorage.setItem('vehicleType', type);
    },
    get(uid) {
      try { return JSON.parse(localStorage.getItem('vehicle:' + uid) || 'null'); } catch (e) { return null; }
    },
    // Forget the active vehicle (on logout). The per-user copy stays, so logging in again skips setup.
    deactivate() {
      localStorage.removeItem('vehicleNumber');
      localStorage.removeItem('vehicleType');
    }
  };

  window.SR = {
    $, toast, loadScript, getSetting, setSetting, friendlyAuthError, setLoading, registerSW, apiFetch,
    addBaseLayer, icon, hydrateIcons, vehicle, sound
  };
  registerSW();
})();
