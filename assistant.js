// Aks: the Safe Raahi AI assistant.
//   You say "Hey Aks, how long to Jaipur, which route is cheapest" (or type it).
//   1. prepare: Aks understands the sentence, finds the places and gets route options with live traffic.
//   2. plan: Aks studies the options (toll, traffic, bike/car rules) and chooses the best one.
//   3. The chosen route is drawn on the map, Aks answers (text and voice), and "start" begins navigation.
// All AI and traffic calls go through our own server, so no keys are in the browser.
// Aks answers in the user's own language: English for English, Hinglish (Roman letters) for Hindi or Hinglish.
(function () {
  'use strict';

  const { $, toast } = SR;

  // FASTag Annual Pass, FY 2026-27 (NHAI). National Highway and Expressway plazas only.
  const PASS = { price: 3075, trips: 200 };
  const DEFAULT_MILEAGE = { car: 15, bike: 40 };
  // Aks only plans for two vehicle kinds. Bus and truck owners are routed like a car.
  const kind = () => (localStorage.getItem('vehicleType') === 'bike' ? 'bike' : 'car');

  // Trip cost settings live in Profile > Trip costs
  function loadPrefs() {
    return {
      mileage: Number(localStorage.getItem('ai:mileage')) || DEFAULT_MILEAGE[kind()],
      fuel: Number(localStorage.getItem('ai:fuel')) || 100,
      hasPass: localStorage.getItem('ai:pass') === 'true'
    };
  }

  // ---------- Sheet ----------
  const sheet = $('aiSheet');
  function open() {
    sheet.classList.remove('hidden');
    setTimeout(() => $('aiText').focus(), 60);
  }
  function close() {
    sheet.classList.add('hidden');
    stopPushToTalk();
  }
  $('aiBtn').addEventListener('click', open);
  $('aiClose').addEventListener('click', close);
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  $('aiChips').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $('aiText').value = b.textContent;
    run({ viaVoice: false });
  });

  // ---------- Speaking (Aks's voice) ----------
  let speaking = false;
  function pickVoice(lang) {
    const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    return voices.find((v) => v.lang === lang) || voices.find((v) => v.lang && v.lang.slice(0, 2) === lang.slice(0, 2)) || null;
  }
  // Say something aloud. The microphone is paused meanwhile so Aks does not hear itself.
  // English is read with an English (India) voice, Hinglish with a Hindi voice.
  function say(text, language) {
    return new Promise((done) => {
      if (!('speechSynthesis' in window) || !text) return done();
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = language === 'hinglish' ? 'hi-IN' : 'en-IN';
        const v = pickVoice(u.lang);
        if (v) u.voice = v;
        speaking = true;
        pauseWake();
        const finish = () => { speaking = false; resumeWake(); done(); };
        u.onend = finish;
        u.onerror = finish;
        window.speechSynthesis.speak(u);
      } catch (e) { speaking = false; done(); }
    });
  }

  // ---------- Listening: push-to-talk and the "Hey Aks" wake word ----------
  // en-IN understands Indian English and Hindi words written in English letters,
  // so the answer always stays in English letters. Aks works out the language from the words.
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const VOICE_LANG = 'en-IN';

  // Push to talk (the mic button)
  let ptt = null;
  function stopPushToTalk() {
    $('aiMic').classList.remove('listening');
    if (ptt) { try { ptt.stop(); } catch (e) { /* already stopped */ } ptt = null; }
  }
  $('aiMic').addEventListener('click', () => {
    if (!Recognition) return toast('Voice input needs Chrome. You can type instead.', 'warn', 4500);
    if (ptt) return stopPushToTalk();
    pauseWake();
    const rec = new Recognition();
    ptt = rec;
    rec.lang = VOICE_LANG;
    rec.interimResults = true;
    let text = '';
    rec.onstart = () => { $('aiMic').classList.add('listening'); setStatus('Listening... speak now'); };
    rec.onresult = (e) => {
      text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      $('aiText').value = stripWake(text).command || text;
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed') toast('Please allow the microphone.', 'error', 4000);
    };
    rec.onend = () => {
      stopPushToTalk();
      resumeWake();
      const cmd = stripWake(text).command || text.trim();
      if (cmd.length > 1) { $('aiText').value = cmd; run({ viaVoice: true }); } else setStatus('');
    };
    try { rec.start(); } catch (e) { stopPushToTalk(); resumeWake(); }
  });

  // Wake word: "Hey Aks". Speech recognition writes the name in different ways, so accept several.
  const NAME = '(?:aks|aaks|aksh|akshh|ax|acts|axe|eks|ex|akash)';
  const GREET = '(?:hey|hay|hi|hello|ok|okay|oye|are|arey)';
  const WAKE_RE = new RegExp('(?:^|[\\s,.!?])' + GREET + '[\\s,]*' + NAME + '(?![a-zA-Z])', 'i');
  const NAME_ONLY_RE = new RegExp('^\\s*' + NAME + '\\s*[,.!?]?\\s*$', 'i');

  // Returns { woke, command } where command is what was said after "Hey Aks"
  function stripWake(text) {
    const m = WAKE_RE.exec(text || '');
    if (m) return { woke: true, command: text.slice(m.index + m[0].length).replace(/^[\s,.:;!?-]+/, '').trim() };
    if (NAME_ONLY_RE.test(text || '')) return { woke: true, command: '' };
    return { woke: false, command: '' };
  }

  const wake = { on: false, rec: null, awaiting: false, awaitTimer: null, failures: 0 };
  const START_RE = /\b(start|shuru|chalo|chalu|navigate)\b/i;
  const STOP_RE = /\b(stop|cancel|ruko|rukiye|band)\b/i;

  function paintWake() {
    $('aiWakeToggle').checked = wake.on;
    $('aiBtn').classList.toggle('listening', wake.on);
  }

  async function onWakeHeard(text) {
    const s = stripWake(text);
    if (s.woke) {
      if (s.command.length > 1) {
        wake.awaiting = false;
        $('aiText').value = s.command;
        run({ viaVoice: true });
      } else {
        // Only the name: answer and wait for the command
        wake.awaiting = true;
        clearTimeout(wake.awaitTimer);
        wake.awaitTimer = setTimeout(() => { wake.awaiting = false; }, 15000);
        setStatus('Aks is listening...');
        say('Yes, tell me.', 'en');
      }
      return;
    }
    if (wake.awaiting) {
      wake.awaiting = false;
      clearTimeout(wake.awaitTimer);
      $('aiText').value = text.trim();
      run({ viaVoice: true });
      return;
    }
    // After a route is shown, simple spoken commands work without the wake word
    if (window.SRNav && window.SRNav.hasPreview()) {
      if (START_RE.test(text)) { window.SRNav.startNav(); say('Starting. Drive safe.', 'en'); }
      else if (STOP_RE.test(text)) { $('routeClose').click(); }
    }
  }

  function startWakeRec() {
    if (!wake.on || speaking || wake.rec || !Recognition) return;
    const rec = new Recognition();
    wake.rec = rec;
    rec.lang = VOICE_LANG;
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (e) => {
      wake.failures = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) onWakeHeard(e.results[i][0].transcript);
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        wake.on = false;
        localStorage.setItem('aks:wake', 'false');
        paintWake();
        toast('Allow the microphone to use "Hey Aks".', 'error', 4500);
      }
    };
    rec.onend = () => {
      wake.rec = null;
      if (wake.on && !speaking && !ptt) {
        // Chrome ends the session after a while: start again, slower if it keeps failing
        wake.failures++;
        setTimeout(startWakeRec, Math.min(5000, 250 * wake.failures));
      }
    };
    try { rec.start(); } catch (e) { wake.rec = null; }
  }
  function pauseWake() {
    if (wake.rec) { const r = wake.rec; wake.rec = null; r.onend = null; try { r.stop(); } catch (e) { /* not running */ } }
  }
  function resumeWake() {
    if (wake.on && !speaking && !ptt) setTimeout(startWakeRec, 300);
  }
  function setWake(on) {
    if (on && !Recognition) { toast('"Hey Aks" needs Chrome.', 'warn', 4500); paintWake(); return; }
    wake.on = on;
    localStorage.setItem('aks:wake', String(on));
    paintWake();
    if (on) { wake.failures = 0; startWakeRec(); toast('Hey Aks is on. Try: "Hey Aks, take me to Jaipur".', 'ok', 3500); }
    else pauseWake();
  }
  $('aiWakeToggle').addEventListener('change', (e) => setWake(e.target.checked));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wake.on) resumeWake();
  });
  // Come back as it was last time (the browser may ask for the microphone again)
  if (localStorage.getItem('aks:wake') === 'true' && Recognition) { wake.on = true; paintWake(); startWakeRec(); }

  // ---------- Status ----------
  function setStatus(t) { $('aiStatus').textContent = t || ''; }
  function resetResult() { $('aiResult').classList.add('hidden'); }

  async function callAks(payload) {
    const res = await SR.apiFetch('/api/aks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) throw new Error(data.error || ('Server error ' + res.status));
    return data;
  }

  // ---------- Dashcam commands (no AI needed) ----------
  function dashcamCommand(text) {
    const s = text.toLowerCase();
    if (!/(dash ?cam|dashcam|recording|video|footage|clip)/.test(s)) return null;
    if (!window.Dashcam) return null;
    if (/\b(save|keep|lock|store)\b/.test(s)) {
      if (!Dashcam.isOn()) return { reply: 'The dashcam is off. Say "start dashcam" first.' };
      Dashcam.lock('Voice');
      return { reply: 'Saving the last ' + Dashcam.minutes() + ' minutes of video.' };
    }
    if (/\b(start|begin|turn on|switch on|on)\b/.test(s)) {
      Dashcam.start();
      return { reply: 'Starting the dashcam.' };
    }
    if (/\b(stop|end|turn off|switch off|off)\b/.test(s)) {
      Dashcam.stop();
      return { reply: 'Dashcam stopped.' };
    }
    return null;
  }

  // "Add a stop at Connaught Place" (works once a destination is on the map)
  async function stopCommand(text) {
    const m = /\b(?:add|include|insert|put)\s+(?:a\s+)?stop\b\s*(?:at|in|near|for|to)?\s*(.+)$/i.exec(text);
    if (!m) return null;
    if (!window.SRNav || !window.SRNav.hasDestination()) return { reply: 'Choose a destination first, then I can add a stop.' };
    const place = m[1].replace(/[.?!]+$/, '').trim();
    try {
      setStatus('Adding a stop at ' + place + '...');
      await window.SRNav.addStopByName(place);
      return { reply: 'Added a stop at ' + place + '.' };
    } catch (e) {
      return { reply: e.message || 'Could not add that stop.' };
    }
  }

  // ---------- Rendering ----------
  let current = null; // { dest, routes, bestIndex }

  function render(metrics, plan) {
    const box = $('aiRoutes');
    box.textContent = '';
    const prefs = loadPrefs();
    let passNote = '';
    metrics.routes.forEach((m, i) => {
      const pr = plan.routes[i] || {};
      const tollPaid = prefs.hasPass && pr.plazas ? Math.round(pr.plazas * PASS.price / PASS.trips) : pr.tollRs;
      const total = tollPaid + m.fuelRs;
      const card = document.createElement('div');
      card.className = 'ai-route' + (i === plan.bestIndex ? ' best' : '') + (pr.allowed === false ? ' blocked' : '');
      const top = document.createElement('div');
      top.className = 'top';
      const name = document.createElement('b');
      name.textContent = 'Route ' + (i + 1) + (m.via[0] ? ' - ' + m.via[0] : '');
      if (i === plan.bestIndex) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'Aks pick'; name.appendChild(t); }
      const price = document.createElement('span');
      price.textContent = pr.allowed === false ? 'not allowed' : 'Rs ' + total;
      top.append(name, price);

      const grid = document.createElement('div');
      grid.className = 'grid';
      const cell = (label, value) => {
        const d = document.createElement('div');
        const b = document.createElement('b'); b.textContent = value;
        d.append(b, document.createTextNode(label));
        grid.appendChild(d);
      };
      cell('time (traffic)', m.minutes + ' min' + (m.trafficDelayMin ? ' (+' + m.trafficDelayMin + ')' : ''));
      cell('distance', m.km + ' km');
      cell('toll plazas', pr.plazas ? '~' + pr.plazas : '0');
      cell('toll (AI est.)', 'Rs ' + (prefs.hasPass && pr.plazas ? tollPaid + ' (pass)' : pr.tollRs));
      cell('fuel (est.)', 'Rs ' + m.fuelRs);
      cell('confidence', pr.confidence || 'low');
      card.append(top, grid);
      if (pr.note) { const n = document.createElement('div'); n.className = 'muted ai-cardnote'; n.textContent = pr.note; card.appendChild(n); }
      box.appendChild(card);

      if (i === plan.bestIndex && !prefs.hasPass && kind() === 'car' && pr.tollRs > 0 && pr.plazas > 0) {
        passNote = ' FASTag Annual Pass (Rs ' + PASS.price + ' for ' + PASS.trips + ' trips): this route has about ' + pr.plazas +
          ' plaza(s), roughly Rs ' + Math.round(pr.plazas * PASS.price / PASS.trips) + ' with the pass against about Rs ' + pr.tollRs +
          ' without it. It pays off if you make ' + Math.ceil(PASS.price / pr.tollRs) + ' or more such trips a year. It works only at National Highway and Expressway plazas.';
      }
    });
    $('aiAnswer').textContent = plan.answer;
    $('aiNote').textContent = (plan.source === 'ai'
      ? 'Toll and fuel are estimates by Aks (AI). Real plaza charges can differ.'
      : 'The AI was busy, so these are rough estimates.') + passNote;
    $('aiResult').classList.remove('hidden');
  }

  // ---------- Main flow ----------
  let running = false;

  async function run(opts) {
    const text = $('aiText').value.trim();
    if (text.length < 2 || running) return;

    const local = dashcamCommand(text) || await stopCommand(text);
    if (local) {
      setStatus(local.reply);
      if (opts.viaVoice) { close(); say(local.reply, 'en'); }
      return;
    }

    if (!window.SRNav || !window.SRApp || !window.SRApp.getMe()) {
      return toast('Waiting for GPS. Try again in a moment.', 'warn');
    }
    running = true;
    resetResult();
    $('aiGo').disabled = true;
    const prefs = loadPrefs();
    const here = window.SRApp.getMe();
    let language = 'en';
    try {
      setStatus('Aks is understanding your request and checking live traffic...');
      const prep = await callAks({ step: 'prepare', text, vehicle: kind(), here });
      if (prep.intent) language = prep.intent.language;
      if (prep.needsDestination) {
        const msg = 'Where would you like to go? Tell me the place.';
        setStatus(msg);
        if (opts.viaVoice) say(msg, 'en');
        return;
      }

      const metrics = {
        request: text,
        from: prep.from.name, to: prep.to.name, vehicle: kind(),
        goal: prep.intent.goal, avoidTolls: prep.intent.avoidTolls, language: prep.intent.language,
        hasAnnualPass: prefs.hasPass,
        routes: prep.routes.map((r) => {
          const dist = {};
          ((r.legs && r.legs[0] && r.legs[0].steps) || []).forEach((s) => { if (s.name) dist[s.name] = (dist[s.name] || 0) + s.distance; });
          const km = r.distance / 1000;
          const x = r.extra || {};
          return {
            km: Math.round(km),
            minutes: Math.round(r.duration / 60),
            trafficDelayMin: Math.round((x.trafficDelaySeconds || 0) / 60),
            via: Object.keys(dist).sort((a, b) => dist[b] - dist[a]).slice(0, 2),
            tollRoadKm: Math.round((x.tollMeters || 0) / 1000),
            fuelRs: Math.round((km / prefs.mileage) * prefs.fuel / 10) * 10
          };
        })
      };

      setStatus('Aks is picking the best route (toll, traffic, cost)...');
      const { plan } = await callAks({ step: 'plan', metrics });

      // The map shows the route Aks chose
      const dest = { name: prep.to.name, lat: prep.to.lat, lng: prep.to.lng };
      current = { dest, routes: prep.routes, bestIndex: plan.bestIndex };
      SRNav.previewRoutes(dest, prep.routes, plan.bestIndex, false, kind());

      render(metrics, plan);
      setStatus('');
      if (opts.viaVoice) {
        close();
        await say((plan.spoken || plan.answer) + (language === 'hinglish' ? ' Start bolo ya button dabao.' : ' Say start, or tap Start.'), language);
      }
    } catch (e) {
      console.error(e);
      setStatus('');
      toast(e.message || 'Something went wrong. Please try again.', 'error', 5000);
      if (opts.viaVoice) say('Sorry, something went wrong. Please try again.', 'en');
    } finally {
      running = false;
      $('aiGo').disabled = false;
    }
  }

  $('aiGo').addEventListener('click', () => run({ viaVoice: false }));
  $('aiText').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run({ viaVoice: false }); } });

  $('aiShow').addEventListener('click', () => {
    close();
    toast('Aks\'s route is on the map. Tap Start.', 'ok', 2500);
  });

  // Expose for tests and other scripts
  window.Aks = { run, setWake, stripWake, say };
})();
