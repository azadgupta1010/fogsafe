# Safe Raahi

Fog safety app for drivers in India: nearby-vehicle alerts, Aks (AI route assistant), navigation with live traffic,
drowsy driver detection, dashcam loop recording, fuel and EV charging finder, and emergency tools.

## Run it on your computer

1. Install Node.js 18 or newer.
2. Create a file named `.env` in this folder (it is ignored by git, never commit it):

   ```
   TOMTOM_KEY=your TomTom key
   GEMINI_KEY=your Google AI Studio key
   ALLOW_ANON=1
   ```

   `ALLOW_ANON=1` lets the local server answer without a Firebase login. Use it only on your own computer.
3. Start the server: `node devserver.js`
4. Open http://localhost:8080/splash.html

Keys stay on the server (`server/api.js`). The browser only talks to `/api/route` and `/api/aks`.

## Put it on Netlify

* `netlify.toml` already sends `/api/*` to `netlify/functions/api.js`.
* In Netlify: Site configuration, Environment variables. Add `TOMTOM_KEY` and `GEMINI_KEY`.
  Do **not** add `ALLOW_ANON`. On the live site only logged-in users can use the API.
* Free Netlify functions stop after 10 seconds. Aks uses two short calls (prepare, plan) to stay under that.

## Where things are

| Part | Files |
| --- | --- |
| Map (MapLibre, dark / satellite / terrain, 3D road view) | `mapview.js`, `script.js` |
| Search, route options, turn-by-turn | `navigation.js`, `places.js` |
| Aks (voice, "Hey Aks", cost analysis) | `assistant.js`, `server/api.js` |
| Dashcam | `dashcam.js` |
| Drowsy detector | `camera.js`, `models/` |
| Fuel and EV | `stations.html`, `stations.js` |
| Shared look and helpers | `theme.css`, `common.js` |

## Good to know

* Toll and fuel amounts come from Aks (AI) and your own mileage and fuel price (Profile, Trip costs). They are estimates.
* The free Gemini key has small daily limits. When it is busy the app shows a rough local estimate instead.
* The dashcam records only while the app is open and the screen is on (a web app cannot record in the background).
* Original, unused artwork is kept in `_source-assets/`. The app uses the small copies in `img/`.
