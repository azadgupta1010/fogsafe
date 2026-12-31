'use strict';
// Server-side API used by the app. It runs in two places with the same code:
//   * devserver.js (local development)
//   * netlify/functions/api.js (production)
// API keys are read from environment variables and never reach the browser:
//   TOMTOM_KEY, GEMINI_KEY, and optionally ALLOW_ANON=1 (local development only).

const TOMTOM_ROUTE = 'https://api.tomtom.com/routing/1/calculateRoute/';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models/';
const GEMINI_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];
// Public Firebase web key (same one that is in firebaseConfig.js). Used only to check login tokens.
const FIREBASE_WEB_KEY = 'AIzaSyB4d-b6-cjBA7MHsubkqnnYUx4RIlZa26g';

// ---------- small helpers ----------
const json = (status, body) => ({ status, body });
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);

function haversineM(a, b) {
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(r(a.latitude)) * Math.cos(r(b.latitude)) * Math.sin(r(b.longitude - a.longitude) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function parseLatLng(s) {
  const m = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(s || ''));
  if (!m) return null;
  const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

async function fetchJson(url, opts, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs || 20000);
  try {
    const res = await fetch(url, Object.assign({}, opts, { signal: ctl.signal }));
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(t);
  }
}

// ---------- access control: only signed-in users may use the paid APIs ----------
const tokenCache = new Map();

async function verifyUser(authHeader, env) {
  if (env.ALLOW_ANON === '1') return true; // local development only
  const m = /^Bearer\s+(.+)$/i.exec(authHeader || '');
  if (!m) return false;
  const token = m[1];
  const hit = tokenCache.get(token);
  if (hit && hit > Date.now()) return true;
  const r = await fetchJson('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FIREBASE_WEB_KEY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: token })
  }, 8000).catch(() => null);
  const ok = !!(r && r.ok && r.data && r.data.users && r.data.users.length);
  if (ok) {
    tokenCache.set(token, Date.now() + 5 * 60 * 1000);
    if (tokenCache.size > 500) tokenCache.clear();
  }
  return ok;
}

// ---------- simple per-IP rate limit (best effort, resets when the instance restarts) ----------
const hits = new Map();
function rateLimited(ip, bucket, max) {
  const key = bucket + '|' + ip;
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 2000) hits.clear();
  return list.length > max;
}

// ---------- TomTom routing with live traffic ----------
// The app routes for two vehicle kinds: bike (motorcycle mode) and everything else as a car.
const TT_MODE = { bike: 'motorcycle' };

function maneuverToStep(code) {
  const c = String(code || '').toUpperCase();
  const map = {
    DEPART: ['depart', ''], ARRIVE: ['arrive', ''], ARRIVE_LEFT: ['arrive', 'left'], ARRIVE_RIGHT: ['arrive', 'right'],
    STRAIGHT: ['continue', 'straight'], FOLLOW: ['continue', 'straight'],
    KEEP_LEFT: ['fork', 'left'], KEEP_RIGHT: ['fork', 'right'],
    BEAR_LEFT: ['turn', 'slight left'], BEAR_RIGHT: ['turn', 'slight right'],
    TURN_LEFT: ['turn', 'left'], TURN_RIGHT: ['turn', 'right'],
    SHARP_LEFT: ['turn', 'sharp left'], SHARP_RIGHT: ['turn', 'sharp right'],
    MAKE_UTURN: ['turn', 'uturn'], ENTER_MOTORWAY: ['on ramp', ''], ENTER_FREEWAY: ['on ramp', ''],
    ENTER_HIGHWAY: ['on ramp', ''], TAKE_EXIT: ['off ramp', ''], MOTORWAY_EXIT_LEFT: ['off ramp', 'left'],
    MOTORWAY_EXIT_RIGHT: ['off ramp', 'right'], TAKE_FERRY: ['continue', 'straight'],
    ROUNDABOUT_CROSS: ['roundabout', 'straight'], ROUNDABOUT_RIGHT: ['roundabout', 'right'],
    ROUNDABOUT_LEFT: ['roundabout', 'left'], ROUNDABOUT_BACK: ['roundabout', 'uturn'],
    MERGE: ['merge', ''], WAYPOINT_REACHED: ['waypoint', '']
  };
  if (c.indexOf('WAYPOINT') === 0) return ['waypoint', '']; // WAYPOINT_LEFT / _RIGHT / _REACHED: a stop on the way
  if (c.indexOf('TRY_MAKE_UTURN') === 0 || c.indexOf('MAKE_UTURN') === 0) return ['turn', 'uturn'];
  return map[c] || ['continue', 'straight'];
}

// Convert a TomTom route into the same shape the app already uses (OSRM-like)
function convertRoute(rt) {
  const pts = [];
  (rt.legs || []).forEach((leg) => (leg.points || []).forEach((p) => pts.push(p)));
  const summary = rt.summary || {};

  let tollM = 0;
  const tollSections = [];
  (rt.sections || []).forEach((s) => {
    if (s.sectionType !== 'TOLL') return;
    let len = 0;
    for (let i = s.startPointIndex + 1; i <= s.endPointIndex && i < pts.length; i++) len += haversineM(pts[i - 1], pts[i]);
    tollM += len;
    tollSections.push({ start: s.startPointIndex, end: s.endPointIndex, meters: Math.round(len) });
  });

  // Slow-traffic stretches (jams and closures), so the app can colour them on the route
  const trafficSections = [];
  (rt.sections || []).forEach((s) => {
    if (s.sectionType !== 'TRAFFIC' || trafficSections.length >= 80) return;
    const cat = s.simpleCategory || '';
    const mag = Number(s.magnitudeOfDelay) || 0;
    if (cat !== 'JAM' && cat !== 'ROAD_CLOSURE') return;
    if (cat === 'JAM' && mag < 1) return;
    trafficSections.push({ start: s.startPointIndex, end: s.endPointIndex, mag: cat === 'ROAD_CLOSURE' ? 4 : Math.min(3, mag), delay: s.delayInSeconds || 0, cat });
  });

  const ins = (rt.guidance && rt.guidance.instructions) || [];
  const steps = ins.map((it, i) => {
    const next = ins[i + 1];
    const mm = maneuverToStep(it.maneuver);
    return {
      distance: next ? Math.max(0, next.routeOffsetInMeters - it.routeOffsetInMeters) : 0,
      duration: next ? Math.max(0, (next.travelTimeInSeconds || 0) - (it.travelTimeInSeconds || 0)) : 0,
      name: it.street || (it.roadNumbers && it.roadNumbers[0]) || '',
      maneuver: {
        type: mm[0], modifier: mm[1],
        location: [it.point.longitude, it.point.latitude],
        exit: it.roundaboutExitNumber
      }
    };
  });

  return {
    distance: summary.lengthInMeters,
    duration: summary.travelTimeInSeconds,
    geometry: { type: 'LineString', coordinates: pts.map((p) => [p.longitude, p.latitude]) },
    legs: [{ steps }],
    extra: {
      source: 'tomtom',
      noTrafficSeconds: summary.noTrafficTravelTimeInSeconds,
      trafficDelaySeconds: summary.trafficDelayInSeconds || 0,
      trafficLengthMeters: summary.trafficLengthInMeters || 0,
      tollMeters: Math.round(tollM),
      tollSections,
      trafficSections
    }
  };
}

// Ask TomTom for route options. Returns { routes } or { status, error }.
async function tomtomRoutes(from, to, via, vehicle, withAlternatives, env) {
  if (!env.TOMTOM_KEY) return { status: 503, error: 'Routing is not configured on the server.' };
  // via is a list of stops between the start and the destination (TomTom accepts them in the path)
  const stops = Array.isArray(via) ? via : (via ? [via] : []);
  const path = [from].concat(stops, [to]).map((p) => p.lat + ',' + p.lng).join(':');
  const params = new URLSearchParams({
    key: env.TOMTOM_KEY,
    traffic: 'true',
    travelMode: TT_MODE[vehicle] || 'car',
    routeType: 'fastest',
    maxAlternatives: withAlternatives ? '2' : '0',
    computeTravelTimeFor: 'all',
    instructionsType: 'text',
    language: 'en-GB',
    routeRepresentation: 'polyline'
  });
  params.append('sectionType', 'toll');
  params.append('sectionType', 'traffic');
  const r = await fetchJson(TOMTOM_ROUTE + path + '/json?' + params.toString(), {}, 25000);
  if (!r.ok || !r.data || !r.data.routes || !r.data.routes.length) {
    const msg = r.data && r.data.error && r.data.error.description;
    return { status: r.status === 400 || r.status === 404 ? 404 : 502, error: msg || 'No route found.' };
  }
  return { routes: r.data.routes.map(convertRoute).sort((a, b) => a.duration - b.duration) };
}

async function routeApi(query, env) {
  const from = parseLatLng(query.from), to = parseLatLng(query.to);
  if (!from || !to) return json(400, { error: 'from and to must look like lat,lng' });
  // via = "lat,lng;lat,lng;lat,lng" (up to 3 stops, in driving order)
  const via = query.via ? String(query.via).split(';').slice(0, 3).map(parseLatLng) : [];
  if (via.some((v) => !v)) return json(400, { error: 'via must look like lat,lng;lat,lng' });
  // TomTom does not give alternative routes when there are stops
  const out = await tomtomRoutes(from, to, via, query.vehicle, query.alternatives !== '0' && !via.length, env);
  return out.routes ? json(200, { routes: out.routes }) : json(out.status, { error: out.error });
}

// ---------- Gemini (AI) ----------
async function callGemini(env, system, user, asJson) {
  if (!env.GEMINI_KEY) throw Object.assign(new Error('Aks is not configured on the server.'), { code: 503 });
  let lastStatus = 502;
  for (const model of GEMINI_MODELS) {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: Object.assign({ temperature: 0.2, maxOutputTokens: 1400 }, asJson ? { responseMimeType: 'application/json' } : {})
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await fetchJson(GEMINI + model + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
        body: JSON.stringify(body)
      }, 25000).catch(() => null);
      if (r && r.ok && r.data && r.data.candidates && r.data.candidates[0]) {
        const parts = (r.data.candidates[0].content && r.data.candidates[0].content.parts) || [];
        const text = parts.map((p) => p.text || '').join('').trim();
        if (text) return text;
      }
      lastStatus = (r && r.status) || 502;
      if (r && [400, 401, 403, 404, 429].indexOf(r.status) >= 0) break; // retrying will not help
      await new Promise((ok) => setTimeout(ok, 700)); // busy (503) or timeout: one more try
    }
    if (lastStatus === 429 || lastStatus === 400 || lastStatus === 401 || lastStatus === 403) break;
  }
  throw Object.assign(new Error(lastStatus === 429 ? 'Aks is busy right now (free AI limit). Try again in a moment.' : 'Could not reach Aks. Please try again.'), { code: lastStatus === 429 ? 429 : 502 });
}

const PARSE_SYSTEM = [
  'You are Aks, the voice assistant of a driving app in India. You read the driver\'s request (English, Hindi or Hinglish).',
  'Reply with JSON only, exactly: {"origin": string|null, "destination": string|null, "via": string|null,',
  '"goal": "cheapest"|"fastest"|"balanced", "avoidTolls": boolean, "language": "en"|"hinglish"}.',
  'origin is null when the user says from here / current location / yahan se or does not name a start.',
  'Return place names only, spelled in English letters, fixing obvious typos (dhli -> Delhi).',
  'goal is "cheapest" for sasta/cheap/kam kharcha, "fastest" for jaldi/fast/quick/kitna time, otherwise "balanced".',
  'avoidTolls is true only if the user asks to avoid or skip tolls.',
  'language is "en" when the user spoke or wrote English. It is "hinglish" when the user used Hindi or Hinglish (even if written in Devanagari). Never anything else.',
  'If the user only greets you or asks something that is not a trip, return destination null.'
].join(' ');

const PLAN_SYSTEM = [
  'You are Aks, the voice assistant inside the Safe Raahi driving app in India. You help a driver choose the best route.',
  'You receive JSON with the request and the route options. Each option was computed live by the app with TomTom traffic:',
  'index, km, minutes (already includes live traffic), trafficDelayMin, via (main roads), tollRoadKm (length of tolled road in map data), fuelRs.',
  'Do these things:',
  '1) For every option estimate the one-way toll in rupees that this vehicle pays, using your own knowledge of NHAI toll plazas',
  'and FASTag fees on those roads (private car/jeep/van rates; expressways cost more). Use tollRoadKm and via as clues.',
  'If you are unsure give your best estimate and set confidence to "low". Never leave tollRs empty. Estimate how many toll plazas are crossed.',
  '2) If the vehicle is "bike": two-wheelers pay no toll at NHAI plazas, so tollRs is 0. Two-wheelers are NOT allowed on expressways or',
  'access-controlled highways: if an option clearly uses one, set allowed=false and say so in note.',
  '3) Pick bestIndex for the goal: cheapest = lowest toll plus fuel, fastest = lowest minutes, balanced = good mix. Respect avoidTolls. Never pick an option with allowed=false.',
  '4) Write "answer": a short reply in the user\'s language (language en = English, language hinglish = Hindi written in English letters; never use Devanagari script),',
  '5 to 8 short lines. Start with the recommendation, then give time (with traffic delay), distance and approx toll for each option,',
  'say toll amounts are approximate, and add one line about the FASTag annual pass (price and trips are in passFacts) if the vehicle is a car and hasAnnualPass is false.',
  'Write "spoken": the same recommendation in 2 or 3 short sentences to be read aloud, no symbols.',
  'Use only the given numbers for time and distance. Plain text, no markdown, no emoji.',
  'Talk about options as Route 1, Route 2, Route 3 where Route 1 is index 0, Route 2 is index 1 and so on. Never say the word index to the driver.',
  'Reply with JSON only: {"bestIndex": number, "routes": [{"index": number, "tollRs": number, "plazas": number, "confidence": "low"|"medium"|"high", "allowed": boolean, "note": string}], "answer": string, "spoken": string}.'
].join(' ');

function cleanPlace(s) {
  if (s === null || s === undefined) return null;
  const t = String(s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
  return t || null;
}

// ---------- Places (OpenStreetMap through Photon, Nominatim as backup) ----------
async function findPlace(name, bias) {
  const q = encodeURIComponent(name);
  let url = 'https://photon.komoot.io/api/?limit=1&lang=en&q=' + q;
  if (bias) url += '&lat=' + bias.lat + '&lon=' + bias.lng + '&location_bias_scale=0.4';
  const r = await fetchJson(url, { headers: { 'User-Agent': 'SafeRaahi/1.0' } }, 9000).catch(() => null);
  const f = r && r.ok && r.data && r.data.features && r.data.features[0];
  if (f && f.geometry && f.geometry.coordinates) {
    const p = f.properties || {};
    const label = [p.name || name, p.state].filter(Boolean).join(', ');
    return { name: label, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
  }
  const n = await fetchJson('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + q,
    { headers: { 'User-Agent': 'SafeRaahi/1.0', 'Accept-Language': 'en' } }, 9000).catch(() => null);
  const d = n && n.ok && Array.isArray(n.data) && n.data[0];
  if (d) return { name: String(d.display_name || name).split(',').slice(0, 2).join(',').trim(), lat: parseFloat(d.lat), lng: parseFloat(d.lon) };
  return null;
}

function viaRoads(route) {
  const dist = {};
  ((route.legs && route.legs[0] && route.legs[0].steps) || []).forEach((s) => {
    if (s.name) dist[s.name] = (dist[s.name] || 0) + s.distance;
  });
  return Object.keys(dist).sort((a, b) => dist[b] - dist[a]).slice(0, 2);
}

const PASS_FACTS = { price: 3075, trips: 200, validFor: 'one year or 200 crossings, whichever is first', where: 'only National Highway and Expressway toll plazas', vehicles: 'private car, jeep, van' };
const num0 = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// Step 1 of 2: understand the request, find the places, get routes with live traffic.
async function aksPrepare(body, env) {
  const text = String(body.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);
  if (text.length < 2) return json(400, { error: 'Tell me where you want to go.' });
  const here = body.here && Number.isFinite(body.here.lat) && Number.isFinite(body.here.lng) ? { lat: body.here.lat, lng: body.here.lng } : null;
  const vehicle = body.vehicle === 'bike' ? 'bike' : 'car';

  const out = await callGemini(env, PARSE_SYSTEM, text, true);
  let p;
  try { p = JSON.parse(out); } catch (e) { return json(502, { error: 'Aks could not understand that. Please say it again.' }); }
  const intent = {
    origin: cleanPlace(p.origin), destination: cleanPlace(p.destination), via: cleanPlace(p.via),
    goal: ['cheapest', 'fastest', 'balanced'].indexOf(p.goal) >= 0 ? p.goal : 'balanced',
    avoidTolls: !!p.avoidTolls,
    language: p.language === 'hinglish' ? 'hinglish' : 'en'
  };
  if (!intent.destination) return json(200, { intent, needsDestination: true });

  const [to, origin, via] = await Promise.all([
    findPlace(intent.destination, here),
    intent.origin ? findPlace(intent.origin, here) : Promise.resolve(null),
    intent.via ? findPlace(intent.via, here) : Promise.resolve(null)
  ]);
  if (!to) return json(404, { error: 'Could not find "' + intent.destination + '". Check the spelling.' });
  if (intent.origin && !origin) return json(404, { error: 'Could not find "' + intent.origin + '". Check the spelling.' });
  const from = origin || (here ? Object.assign({ name: 'My location' }, here) : null);
  if (!from) return json(400, { error: 'GPS location is not available.' });

  const rr = await tomtomRoutes(from, to, via, vehicle, true, env);
  if (!rr.routes) return json(rr.status || 502, { error: rr.error });
  const routes = rr.routes.slice(0, 3);
  return json(200, { intent, from, to, via, vehicle, routes });
}

// Local fallback when the AI is not available (rough per-km toll, simple rules)
function fallbackPlan(m, vehicle, goal, avoidTolls) {
  const rate = vehicle === 'bike' ? 0 : 1.8;
  const routes = m.routes.map((r) => {
    const toll = Math.round((r.tollRoadKm * rate) / 10) * 10;
    return { index: r.index, tollRs: toll, plazas: r.tollRoadKm > 1 && rate > 0 ? Math.max(1, Math.round(r.tollRoadKm / 60)) : 0, confidence: 'low', allowed: true, note: 'rough estimate' };
  });
  const score = (r) => { const x = m.routes[r.index]; const cost = r.tollRs + x.fuelRs; return goal === 'fastest' ? x.minutes : goal === 'cheapest' ? cost : cost + x.minutes * 2; };
  let pool = routes;
  if (avoidTolls) { const least = Math.min.apply(null, routes.map((r) => m.routes[r.index].tollRoadKm)); pool = routes.filter((r) => m.routes[r.index].tollRoadKm <= least + 5); }
  const best = pool.reduce((a, b) => (score(b) < score(a) ? b : a), pool[0]);
  const b = m.routes[best.index];
  const answer = 'Best: Route ' + (best.index + 1) + ' (' + b.via.join(', ') + '). ' + b.minutes + ' min' + (b.trafficDelayMin ? ' (traffic +' + b.trafficDelayMin + ' min)' : '') + ', ' + b.km + ' km, toll approx Rs ' + best.tollRs + '. Amounts are rough estimates.';
  return { bestIndex: best.index, routes, answer, spoken: 'Route ' + (best.index + 1) + ' is the best choice. It takes about ' + b.minutes + ' minutes.', source: 'estimate' };
}

// Step 2 of 2: Aks studies the options (toll, traffic, vehicle rules) and chooses.
async function aksPlan(body, env) {
  const m = body.metrics;
  if (!m || !Array.isArray(m.routes) || !m.routes.length || m.routes.length > 4) return json(400, { error: 'Bad data.' });
  const vehicle = m.vehicle === 'bike' ? 'bike' : 'car';
  const goal = ['cheapest', 'fastest', 'balanced'].indexOf(m.goal) >= 0 ? m.goal : 'balanced';
  const clean = {
    request: String(m.request || '').slice(0, 300),
    from: cleanPlace(m.from), to: cleanPlace(m.to),
    vehicle, goal, avoidTolls: !!m.avoidTolls,
    language: m.language === 'hinglish' ? 'hinglish' : 'en',
    hasAnnualPass: !!m.hasAnnualPass,
    passFacts: PASS_FACTS,
    routes: m.routes.map((r, i) => ({
      index: i,
      km: num0(r.km, 0, 5000, 0), minutes: num0(r.minutes, 0, 6000, 0), trafficDelayMin: num0(r.trafficDelayMin, 0, 600, 0),
      via: (Array.isArray(r.via) ? r.via : []).slice(0, 2).map((v) => String(v).slice(0, 60)),
      tollRoadKm: num0(r.tollRoadKm, 0, 5000, 0), fuelRs: num0(r.fuelRs, 0, 100000, 0)
    }))
  };
  const fb = fallbackPlan(clean, vehicle, goal, clean.avoidTolls);
  let plan;
  try {
    const raw = await callGemini(env, PLAN_SYSTEM, JSON.stringify(clean), true);
    const j = JSON.parse(raw);
    const byIndex = {};
    (Array.isArray(j.routes) ? j.routes : []).forEach((r) => { byIndex[Number(r.index)] = r; });
    const routes = clean.routes.map((c, i) => {
      const r = byIndex[i] || {};
      const allowed = r.allowed !== false;
      return {
        index: i,
        tollRs: vehicle === 'bike' ? 0 : num0(r.tollRs, 0, 20000, fb.routes[i].tollRs),
        plazas: vehicle === 'bike' ? 0 : Math.round(num0(r.plazas, 0, 60, fb.routes[i].plazas)),
        confidence: ['low', 'medium', 'high'].indexOf(r.confidence) >= 0 ? r.confidence : 'low',
        allowed,
        note: String(r.note || '').slice(0, 140)
      };
    });
    let best = Math.round(num0(j.bestIndex, 0, routes.length - 1, fb.bestIndex));
    if (!routes[best].allowed) { const ok = routes.find((r) => r.allowed); best = ok ? ok.index : best; }
    plan = {
      bestIndex: best, routes,
      answer: String(j.answer || fb.answer).slice(0, 1600),
      spoken: String(j.spoken || '').slice(0, 500) || fb.spoken,
      source: 'ai'
    };
  } catch (e) {
    console.warn('Aks plan fallback:', e && e.message);
    plan = fb;
    plan.aiError = (e && e.message) || 'AI unavailable';
  }
  return json(200, { plan });
}

async function aksApi(body, env) {
  if (body && body.step === 'plan') return aksPlan(body, env);
  return aksPrepare(body || {}, env);
}

// ---------- entry point ----------
async function handle(req, env) {
  // req: { name: 'route'|'aks', method, query, body, headers, ip }
  try {
    if (!(await verifyUser(req.headers && (req.headers.authorization || req.headers.Authorization), env))) {
      return json(401, { error: 'Please log in again.' });
    }
    if (req.name === 'route' && req.method === 'GET') {
      if (rateLimited(req.ip || 'x', 'route', 40)) return json(429, { error: 'Too many requests. Wait a minute.' });
      return await routeApi(req.query || {}, env);
    }
    if (req.name === 'aks' && req.method === 'POST') {
      if (rateLimited(req.ip || 'x', 'aks', 20)) return json(429, { error: 'Too many requests. Wait a minute.' });
      return await aksApi(req.body || {}, env);
    }
    return json(404, { error: 'Not found.' });
  } catch (e) {
    console.error('API error', e && e.message);
    return json(e && e.code ? e.code : 500, { error: (e && e.message) || 'Server error.' });
  }
}

module.exports = { handle };