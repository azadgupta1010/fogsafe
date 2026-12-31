// Opening splash. Routes to the right page once the minimum display time has passed:
//   signed in + vehicle saved -> map, signed in -> vehicle form, otherwise -> welcome page.
(function () {
  'use strict';
  const MIN_MS = 1800;
  const started = Date.now();
  let done = false;

  function go(url) {
    if (done) return;
    done = true;
    const el = document.getElementById('splash');
    el.classList.add('leaving');
    setTimeout(() => { location.replace(url); }, 220);
  }

  function route(user) {
    // Vehicle already saved for this account: skip setup and open the map
    const target = user ? (SR.vehicle.activate(user.uid) ? 'index.html' : 'vehicleInput.html') : 'home.html';
    const wait = Math.max(0, MIN_MS - (Date.now() - started));
    setTimeout(() => go(target), wait);
  }

  // Tap to skip straight to the welcome page when we know nothing yet
  let resolvedTarget = null;

  try {
    firebase.auth().onAuthStateChanged(function once(user) {
      if (resolvedTarget) return;
      resolvedTarget = true;
      route(user);
    });
  } catch (e) {
    route(null);
  }

  // Safety net: never get stuck here (offline, blocked CDN)
  setTimeout(() => { if (!resolvedTarget) { resolvedTarget = true; route(null); } }, 4500);
})();
