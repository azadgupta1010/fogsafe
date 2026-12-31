// Dashcam: loop recording with the phone's back camera.
//
// How it works (and why):
//  * A recorder cannot "forget" old video while it runs, so the video is cut into 1 minute files.
//  * Each file is stored in IndexedDB. Only the newest N minutes of normal files are kept, older ones are deleted.
//    N is chosen by the user (2, 5, 10, 20 or any number from 1 to 120).
//  * When something happens (button, "Hey Aks, save the video", or a hard impact while moving) all files in the
//    buffer are locked so they are never deleted, and recording continues for 30 more seconds so the end is captured.
//  * Limits of a web app: it records only while the app is open and the screen is on (the app keeps the screen awake).
(function () {
  'use strict';

  const { $, toast } = SR;

  const SEG_MS = 60000;   // length of one video file
  const POST_MS = 30000;  // keep recording this long after an event
  const IMPACT_G = 4;     // hard impact threshold, in g
  const QUALITY = {
    low: { w: 854, h: 480, bps: 900000 },
    med: { w: 1280, h: 720, bps: 1800000 },
    high: { w: 1920, h: 1080, bps: 4000000 }
  };

  // ---------- Settings ----------
  const get = (k, d) => { const v = localStorage.getItem('dash:' + k); return v === null ? d : v; };
  const put = (k, v) => localStorage.setItem('dash:' + k, String(v));
  const minutes = () => Math.min(120, Math.max(1, Number(get('min', 10)) || 10));
  const quality = () => QUALITY[get('quality', 'med')] || QUALITY.med;

  // ---------- IndexedDB ----------
  let dbPromise = null;
  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const r = indexedDB.open('safe-raahi-dashcam', 1);
        r.onupgradeneeded = () => {
          r.result.createObjectStore('segments', { keyPath: 'id', autoIncrement: true });
          r.result.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbPromise;
  }
  const wrap = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  async function dbAll(name) { const d = await openDb(); return wrap(d.transaction(name, 'readonly').objectStore(name).getAll()); }
  async function dbPut(name, value) { const d = await openDb(); return wrap(d.transaction(name, 'readwrite').objectStore(name).put(value)); }
  async function dbDel(name, id) { const d = await openDb(); return wrap(d.transaction(name, 'readwrite').objectStore(name).delete(id)); }

  // ---------- Recorder state ----------
  const st = {
    on: false, starting: false, stream: null, cur: null, timer: null, tick: null,
    mime: '', startedAt: 0, lockUntil: 0, eventId: null, lastImpact: 0, auto: false, resume: false
  };

  function pickMime() {
    const list = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4'];
    return list.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  }

  function newRecorder() {
    const opts = { videoBitsPerSecond: quality().bps };
    if (st.mime) opts.mimeType = st.mime;
    const rec = new MediaRecorder(st.stream, opts);
    const seg = { rec, start: Date.now(), chunks: [] };
    rec.ondataavailable = (e) => { if (e.data && e.data.size) seg.chunks.push(e.data); };
    rec.onstop = () => saveSegment(seg);
    rec.start(5000);
    return seg;
  }

  async function saveSegment(seg) {
    const type = st.mime ? st.mime.split(';')[0] : 'video/webm';
    const blob = new Blob(seg.chunks, { type });
    if (blob.size < 2000) return;
    const locked = seg.start < st.lockUntil; // started before the event window ended: keep it
    try {
      await dbPut('segments', { t: seg.start, dur: Date.now() - seg.start, blob, mime: type, locked, eventId: locked ? st.eventId : null });
      await prune();
      refreshStorage();
      if (locked) renderClips();
    } catch (e) {
      console.warn('Dashcam: could not store a file', e);
      toast('Dashcam storage is full or blocked. Free some space.', 'error', 5000);
    }
  }

  // Keep only the newest N minutes of normal (unlocked) files
  async function prune() {
    const keep = Math.max(1, Math.ceil((minutes() * 60000) / SEG_MS));
    const segs = (await dbAll('segments')).filter((s) => !s.locked).sort((a, b) => a.t - b.t);
    for (let i = 0; i < segs.length - keep; i++) await dbDel('segments', segs[i].id);
  }

  function scheduleRotate() {
    clearTimeout(st.timer);
    st.timer = setTimeout(rotate, SEG_MS);
  }
  // Start the next file first, then stop the old one, so no moment is lost between files
  function rotate() {
    if (!st.on) return;
    const old = st.cur;
    try { st.cur = newRecorder(); } catch (e) { console.warn('Dashcam rotate failed', e); }
    setTimeout(() => { try { old.rec.stop(); } catch (e) { /* already stopped */ } }, 400);
    scheduleRotate();
  }

  // ---------- Start / stop ----------
  async function start(opts) {
    if (st.on || st.starting) return st.on;
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      toast('This browser cannot record video. Use Chrome or Safari.', 'error', 4500);
      return false;
    }
    st.starting = true;
    // iOS asks for motion permission and needs the tap, so do it before any waiting
    if (get('crash', 'true') === 'true' && window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
      try { DeviceMotionEvent.requestPermission(); } catch (e) { /* optional */ }
    }
    try {
      const q = quality();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: 24 } },
        audio: get('audio', 'false') === 'true'
      });
      st.stream = stream;
      st.mime = pickMime();
      st.on = true;
      st.startedAt = Date.now();
      st.auto = !!(opts && opts.auto);
      st.resume = false;
      stream.getVideoTracks()[0].onended = onTrackEnded;
      st.cur = newRecorder();
      scheduleRotate();
      if (get('crash', 'true') === 'true') window.addEventListener('devicemotion', onMotion);
      clearInterval(st.tick);
      st.tick = setInterval(paint, 1000);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      paint();
      showPreview();
      return true;
    } catch (e) {
      console.warn('Dashcam start failed', e);
      const name = e && e.name;
      toast(name === 'NotAllowedError' ? 'Camera permission denied.'
        : name === 'NotReadableError' ? 'The camera is busy. Turn off the Drowsy detector or other camera apps first.'
          : 'Could not start the dashcam.', 'error', 5000);
      return false;
    } finally {
      st.starting = false;
    }
  }

  function stop() {
    if (!st.on) return;
    st.on = false;
    clearTimeout(st.timer);
    clearInterval(st.tick);
    window.removeEventListener('devicemotion', onMotion);
    try { st.cur.rec.stop(); } catch (e) { /* already stopped */ }
    const stream = st.stream;
    st.stream = null;
    setTimeout(() => { if (stream) stream.getTracks().forEach((t) => t.stop()); }, 400);
    paint();
    showPreview();
  }

  function onTrackEnded() {
    if (!st.on) return;
    const wasHidden = document.visibilityState !== 'visible';
    stop();
    st.resume = wasHidden;
    toast('The camera stopped. Dashcam records only while the app is open and the screen is on.', 'warn', 6000);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && st.resume && !st.on) start();
  });

  // ---------- Saving the moment ----------
  async function lock(reason) {
    if (!st.on) { toast('Start the dashcam first.', 'warn'); return false; }
    const now = Date.now();
    const me = window.SRApp && window.SRApp.getMe();
    const id = await dbPut('events', {
      t: now, reason,
      lat: me ? me.lat : null, lng: me ? me.lng : null,
      speed: window.SRApp ? Math.round(window.SRApp.recentSpeedKmh(8000)) : null,
      minutes: minutes()
    });
    st.lockUntil = now + POST_MS;
    st.eventId = id;
    const segs = await dbAll('segments');
    for (const s of segs) {
      if (!s.locked) { s.locked = true; s.eventId = id; await dbPut('segments', s); }
    }
    toast('Saving the last ' + minutes() + ' min and the next 30 s.', 'ok', 4000);
    if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate([150, 80, 150]);
    renderClips();
    return true;
  }

  // Hard impact while the car was moving
  function onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a) return;
    const g = Math.hypot(a.x || 0, a.y || 0, a.z || 0) / 9.81;
    const now = Date.now();
    if (g >= IMPACT_G && now - st.lastImpact > 60000 && window.SRApp && window.SRApp.recentSpeedKmh(8000) >= 15) {
      st.lastImpact = now;
      lock('Impact');
    }
  }

  // ---------- UI ----------
  const sheet = $('dashSheet');
  const fmtClock = (ms) => {
    const s = Math.floor(ms / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };
  const mb = (bytes) => (bytes / 1048576).toFixed(bytes > 104857600 ? 0 : 1);

  function paint() {
    const btn = $('dashBtn');
    btn.classList.toggle('rec', st.on);
    btn.setAttribute('aria-pressed', String(st.on));
    $('dashLabel').textContent = st.on ? 'REC ' + fmtClock(Date.now() - st.startedAt) : 'Dashcam';
    const s = $('dashStatus');
    s.classList.toggle('rec', st.on);
    s.textContent = st.on
      ? 'Recording ' + fmtClock(Date.now() - st.startedAt) + '. Keeping the last ' + minutes() + ' min.'
      : 'Off. Not recording.';
    $('dashToggle').textContent = st.on ? 'Stop recording' : 'Start recording';
    $('dashSave').disabled = !st.on;
    $('dashSaveMin').textContent = String(minutes());
  }

  function showPreview() {
    const v = $('dashPreview');
    const visible = st.on && !sheet.classList.contains('hidden');
    v.classList.toggle('hidden', !visible);
    if (visible) { v.srcObject = st.stream; v.play().catch(() => {}); } else { v.srcObject = null; }
  }

  async function refreshStorage() {
    try {
      const segs = await dbAll('segments');
      const used = segs.reduce((n, s) => n + (s.blob ? s.blob.size : 0), 0);
      const perMin = (quality().bps / 8) * 60;
      let text = 'Stored on this phone: ' + mb(used) + ' MB. ' + minutes() + ' min at this quality needs about ' + mb(perMin * minutes()) + ' MB.';
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        if (e.quota) text += ' Free space: about ' + mb(Math.max(0, e.quota - (e.usage || 0))) + ' MB.';
      }
      $('dashStorage').textContent = text;
    } catch (e) { /* storage info is optional */ }
  }

  // ----- saved clips -----
  let currentUrls = [];
  function stopPlayer() {
    const v = $('dashVideo');
    v.pause();
    v.removeAttribute('src');
    v.load();
    currentUrls.forEach((u) => URL.revokeObjectURL(u));
    currentUrls = [];
    $('dashPlayerBox').classList.add('hidden');
  }
  function playParts(parts, i) {
    if (i >= parts.length) return stopPlayer();
    const v = $('dashVideo');
    const url = URL.createObjectURL(parts[i].blob);
    currentUrls.push(url);
    v.src = url;
    v.onended = () => playParts(parts, i + 1);
    $('dashPlayerBox').classList.remove('hidden');
    v.play().catch(() => {});
    $('dashPlayerBox').scrollIntoView({ block: 'nearest' });
  }
  function download(parts, stamp) {
    parts.forEach((p, i) => {
      setTimeout(() => {
        const url = URL.createObjectURL(p.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'safe-raahi-' + stamp + '-part' + (i + 1) + (p.mime && p.mime.indexOf('mp4') >= 0 ? '.mp4' : '.webm');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }, i * 500);
    });
  }

  async function renderClips() {
    const box = $('dashClips');
    let events, segs;
    try { events = (await dbAll('events')).sort((a, b) => b.t - a.t); segs = await dbAll('segments'); } catch (e) { return; }
    box.textContent = '';
    if (!events.length) {
      const p = document.createElement('p');
      p.className = 'muted dash-hint';
      p.textContent = 'Nothing saved yet. Tap "Save last ... min" or say "Hey Aks, save the video".';
      box.appendChild(p);
      return;
    }
    events.forEach((ev) => {
      const parts = segs.filter((s) => s.eventId === ev.id).sort((a, b) => a.t - b.t);
      if (!parts.length && Date.now() - ev.t > 120000) { dbDel('events', ev.id); return; }
      const size = parts.reduce((n, s) => n + s.blob.size, 0);
      const d = new Date(ev.t);
      const stamp = d.toISOString().slice(0, 16).replace(/[-:T]/g, '');

      const card = document.createElement('div');
      card.className = 'dash-clip';
      const t = document.createElement('div');
      t.className = 't';
      const left = document.createElement('span');
      left.textContent = d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const right = document.createElement('span');
      right.textContent = ev.reason;
      t.append(left, right);
      const m = document.createElement('div');
      m.className = 'm';
      m.textContent = parts.length + ' file(s), ' + mb(size) + ' MB' + (ev.speed ? ', ' + ev.speed + ' km/h' : '');
      const row = document.createElement('div');
      row.className = 'parts';
      parts.forEach((p, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'Play ' + (i + 1);
        b.addEventListener('click', () => playParts(parts, i));
        row.appendChild(b);
      });
      const acts = document.createElement('div');
      acts.className = 'acts';
      const dl = document.createElement('button');
      dl.type = 'button'; dl.textContent = 'Download';
      dl.addEventListener('click', () => download(parts, stamp));
      acts.appendChild(dl);
      if (ev.lat !== null && ev.lat !== undefined) {
        const a = document.createElement('a');
        a.href = 'https://www.google.com/maps?q=' + ev.lat + ',' + ev.lng;
        a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Location';
        acts.appendChild(a);
      }
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'del'; del.textContent = 'Delete';
      del.addEventListener('click', async () => {
        if (!confirm('Delete this saved clip?')) return;
        for (const p of parts) await dbDel('segments', p.id);
        await dbDel('events', ev.id);
        renderClips(); refreshStorage();
      });
      acts.appendChild(del);
      card.append(t, m, row, acts);
      box.appendChild(card);
    });
  }

  // ----- settings controls -----
  function paintSettings() {
    const mins = minutes();
    $('dashLen').querySelectorAll('[data-min]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.min) === mins)));
    const custom = [2, 5, 10, 20].indexOf(mins) < 0;
    $('dashCustom').value = custom ? mins : '';
    $('dashQuality').value = get('quality', 'med');
    $('dashAudio').checked = get('audio', 'false') === 'true';
    $('dashCrash').checked = get('crash', 'true') === 'true';
    $('dashAuto').checked = get('auto', 'false') === 'true';
  }
  function setMinutes(n) {
    put('min', Math.min(120, Math.max(1, Math.round(n))));
    paintSettings(); paint(); prune().then(refreshStorage);
  }
  $('dashLen').addEventListener('click', (e) => {
    const b = e.target.closest('[data-min]');
    if (b) setMinutes(Number(b.dataset.min));
  });
  $('dashCustom').addEventListener('change', (e) => { const n = Number(e.target.value); if (n >= 1) setMinutes(n); });
  $('dashQuality').addEventListener('change', (e) => {
    put('quality', e.target.value);
    refreshStorage();
    if (st.on) toast('Quality applies from the next 1-minute file. Resolution changes after restarting.', '', 3500);
  });
  $('dashAudio').addEventListener('change', (e) => { put('audio', e.target.checked); if (st.on) toast('Restart the dashcam to change sound.', '', 3000); });
  $('dashCrash').addEventListener('change', (e) => {
    put('crash', e.target.checked);
    if (st.on) { window.removeEventListener('devicemotion', onMotion); if (e.target.checked) window.addEventListener('devicemotion', onMotion); }
  });
  $('dashAuto').addEventListener('change', (e) => put('auto', e.target.checked));

  $('dashToggle').addEventListener('click', () => { if (st.on) stop(); else start(); });
  $('dashSave').addEventListener('click', () => lock('Manual'));
  $('dashPlayerClose').addEventListener('click', stopPlayer);

  function openSheet() {
    paintSettings(); paint(); refreshStorage(); renderClips();
    sheet.classList.remove('hidden');
    showPreview();
  }
  function closeSheet() { sheet.classList.add('hidden'); stopPlayer(); showPreview(); }
  $('dashBtn').addEventListener('click', openSheet);
  $('dashClose').addEventListener('click', closeSheet);
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

  paint();

  // ---------- API for other scripts (Aks, navigation) ----------
  window.Dashcam = {
    start, stop, lock,
    isOn: () => st.on,
    minutes,
    // Internal helpers, exposed so the storage rules can be tested without waiting for real recordings
    _test: { prune, dbAll, dbPut, dbDel },
    open: openSheet,
    // Optional: record automatically while navigating
    onNavStart: () => { if (get('auto', 'false') === 'true' && !st.on) start({ auto: true }); },
    onNavEnd: () => { if (st.auto && st.on) { st.auto = false; stop(); } }
  };
})();
