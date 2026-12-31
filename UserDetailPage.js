(function () {
  'use strict';
  const { $, toast, getSetting, setSetting, setLoading } = SR;

  const AVATAR_PLACEHOLDER = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#07242b"/>' +
    '<circle cx="48" cy="38" r="17" fill="#22e0ea" opacity=".85"/>' +
    '<path d="M14 90c3-19 17-28 34-28s31 9 34 28z" fill="#22e0ea" opacity=".85"/></svg>');

  let user = null;
  let profile = {};   // data loaded from Firestore

  const fs = () => firebase.firestore();
  const userDoc = () => fs().collection('users').doc(user.uid);

  // ---------- Render ----------
  function vehicleText() {
    const n = localStorage.getItem('vehicleNumber');
    const t = localStorage.getItem('vehicleType');
    if (!n) return 'Not added';
    return t ? n + ' (' + t + ')' : n;
  }

  function paintVehicle() {
    const n = localStorage.getItem('vehicleNumber');
    const t = localStorage.getItem('vehicleType');
    $('profileVehicle').textContent = n || 'Not added';
    $('vehicleKind').textContent = t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Add your vehicle to get started';
    const img = $('vehicleImg');
    if (t && /^(car|bike|bus|truck)$/.test(t)) { img.src = 'img/' + t + '.jpg'; img.hidden = false; } else img.hidden = true;
  }

  function render() {
    $('profileName').textContent = profile.name || user.displayName || 'Driver';
    $('profileEmail').textContent = user.email || '';
    $('profilePhone').textContent = profile.phone || 'Not added';
    paintVehicle();
    $('profileImage').src = profile.profilePic || localStorage.getItem('profilePic') || AVATAR_PLACEHOLDER;
  }

  // ---------- Settings ----------
  function initSettings() {
    const sound = $('notificationSoundToggle');
    const auto = $('autoUpdateToggle');
    sound.checked = !!getSetting('notificationSound');
    auto.checked = !!getSetting('autoUpdate');

    sound.addEventListener('change', () => setSetting('notificationSound', sound.checked));
    auto.addEventListener('change', () => {
      setSetting('autoUpdate', auto.checked);
      toast(auto.checked ? 'Your location is shared with nearby drivers.' :
        'Location sharing is off. You will not appear on other maps.', auto.checked ? 'ok' : 'warn', 3800);
    });
  }

  // ---------- Hey Aks and dashcam (same keys the map page reads) ----------
  function initAksDash() {
    const wake = $('wakeToggle');
    wake.checked = localStorage.getItem('aks:wake') === 'true';
    wake.addEventListener('change', () => {
      localStorage.setItem('aks:wake', String(wake.checked));
      toast(wake.checked ? 'Hey Aks will turn on when you open the map.' : 'Hey Aks is off.', wake.checked ? 'ok' : 'warn', 3000);
    });
    const g = (k, d) => { const v = localStorage.getItem('dash:' + k); return v === null ? d : v; };
    const p = (k, v) => localStorage.setItem('dash:' + k, String(v));
    $('pDashMin').value = g('min', 10);
    $('pDashQuality').value = g('quality', 'med');
    $('pDashAudio').checked = g('audio', 'false') === 'true';
    $('pDashCrash').checked = g('crash', 'true') === 'true';
    $('pDashAuto').checked = g('auto', 'false') === 'true';
    $('pDashMin').addEventListener('change', (e) => {
      const v = Math.min(120, Math.max(1, Math.round(Number(e.target.value)) || 10));
      e.target.value = v; p('min', v);
    });
    $('pDashQuality').addEventListener('change', (e) => p('quality', e.target.value));
    $('pDashAudio').addEventListener('change', (e) => p('audio', e.target.checked));
    $('pDashCrash').addEventListener('change', (e) => p('crash', e.target.checked));
    $('pDashAuto').addEventListener('change', (e) => p('auto', e.target.checked));
  }

  // ---------- Trip costs (read by the Aks assistant on the map page) ----------
  function initCosts() {
    const isBike = localStorage.getItem('vehicleType') === 'bike';
    const defaultMileage = isBike ? 40 : 15;
    $('costMileage').value = localStorage.getItem('ai:mileage') || defaultMileage;
    $('costFuel').value = localStorage.getItem('ai:fuel') || 100;
    $('costPass').checked = localStorage.getItem('ai:pass') === 'true';
    $('mileageHint').textContent = 'Kilometres per litre (' + (isBike ? 'bike' : 'car') + ')';
    $('costMileage').addEventListener('change', (e) => { if (Number(e.target.value) > 0) localStorage.setItem('ai:mileage', e.target.value); });
    $('costFuel').addEventListener('change', (e) => { if (Number(e.target.value) > 0) localStorage.setItem('ai:fuel', e.target.value); });
    $('costPass').addEventListener('change', (e) => localStorage.setItem('ai:pass', String(e.target.checked)));
  }

  // ---------- Photo: shrink before saving so it stays fast and well under Firestore limits ----------
  function shrinkImage(file, size) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const s = Math.min(img.width, img.height);
        const c = document.createElement('canvas');
        c.width = c.height = size;
        c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Unsupported image')); };
      img.src = url;
    });
  }

  $('avatarBtn').addEventListener('click', () => $('profileUpload').click());
  $('profileUpload').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const dataUrl = await shrinkImage(file, 256);
      $('profileImage').src = dataUrl;
      localStorage.setItem('profilePic', dataUrl);
      profile.profilePic = dataUrl;
      await userDoc().set({ profilePic: dataUrl }, { merge: true });
      toast('Profile photo updated.', 'ok');
    } catch (err) {
      console.error(err);
      toast('Could not update the photo.', 'error');
    }
    e.target.value = '';
  });

  // ---------- Edit profile ----------
  const modal = $('profileModal');
  const closeModal = () => modal.classList.add('hidden');
  $('editBtn').addEventListener('click', () => {
    $('editName').value = profile.name || user.displayName || '';
    $('editPhone').value = profile.phone || '';
    modal.classList.remove('hidden');
    $('editName').focus();
  });
  $('cancelEdit').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  $('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('editName').value.trim();
    const phone = $('editPhone').value.trim();
    const btn = $('saveBtn');
    setLoading(btn, true);
    try {
      await userDoc().set({ name, phone, email: user.email || '' }, { merge: true });
      profile.name = name;
      profile.phone = phone;
      render();
      closeModal();
      toast('Profile saved.', 'ok');
    } catch (err) {
      console.error(err);
      toast('Could not save: ' + err.message, 'error', 5000);
    } finally {
      setLoading(btn, false);
    }
  });

  // ---------- Feedback ----------
  $('feedbackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = $('feedbackMessage').value.trim();
    if (!message) return toast('Please write your feedback first.', 'warn');
    const btn = $('feedbackBtn');
    setLoading(btn, true);
    try {
      const data = {
        name: $('feedbackName').value.trim() || 'Anonymous',
        email: $('feedbackEmail').value.trim() || 'Not provided',
        message,
        timestamp: firebase.firestore.FieldValue.serverTimestamp()
      };
      if (user) data.userId = user.uid;
      await fs().collection('feedback').add(data);
      $('feedbackForm').reset();
      toast('Thanks for your feedback!', 'ok');
    } catch (err) {
      console.error(err);
      toast('Could not send feedback: ' + err.message, 'error', 5000);
    } finally {
      setLoading(btn, false);
    }
  });

  // ---------- Logout ----------
  $('logoutBtn').addEventListener('click', async () => {
    try {
      await firebase.auth().signOut();
    } catch (e) { /* go to the welcome page anyway */ }
    localStorage.removeItem('profilePic');
    SR.vehicle.deactivate(); // the saved vehicle of this account stays, so next login skips setup
    location.replace('home.html');
  });

  // ---------- Boot ----------
  $('profileImage').src = localStorage.getItem('profilePic') || AVATAR_PLACEHOLDER;
  initSettings();
  initCosts();
  initAksDash();

  firebase.auth().onAuthStateChanged(async (u) => {
    if (!u) { location.replace('login.html'); return; }
    user = u;
    $('feedbackName').value = u.displayName || '';
    $('feedbackEmail').value = u.email || '';
    render();
    try {
      const doc = await userDoc().get();
      if (doc.exists) {
        profile = doc.data() || {};
        if (profile.profilePic) localStorage.setItem('profilePic', profile.profilePic);
        render();
      }
    } catch (err) {
      console.warn('Could not load profile', err);
    }
  });
})();
