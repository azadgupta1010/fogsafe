(function () {
  'use strict';
  const { $ } = SR;
  const input = $('vehicleNumber');
  // State code, 1-2 digit RTO, 1-3 series letters, 4 digits. Example: HR 35 V 8754
  const PLATE = /^[A-Z]{2} \d{1,2} [A-Z]{1,3} \d{4}$/;

  // Auto-format as the user types: HR35V8754 -> HR 35 V 8754
  function format(raw) {
    const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const m = s.match(/^([A-Z]{0,2})(\d{0,2})([A-Z]{0,3})(\d{0,4})/);
    if (!m) return raw.toUpperCase();
    return m.slice(1).filter(Boolean).join(' ');
  }

  input.addEventListener('input', () => {
    const atEnd = input.selectionStart === input.value.length;
    const f = format(input.value);
    if (f !== input.value) {
      input.value = f;
      if (atEnd) input.setSelectionRange(f.length, f.length);
    }
    $('numberError').classList.add('hidden');
  });

  document.querySelectorAll('input[name="vtype"]').forEach((r) =>
    r.addEventListener('change', () => $('typeError').classList.add('hidden')));

  // Prefill from last time
  const savedNumber = localStorage.getItem('vehicleNumber');
  const savedType = localStorage.getItem('vehicleType');
  if (savedNumber) input.value = savedNumber;
  if (savedType) {
    const r = document.querySelector('input[name="vtype"][value="' + savedType + '"]');
    if (r) r.checked = true;
  }

  $('vehicleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const number = input.value.trim().replace(/\s+/g, ' ');
    const type = (document.querySelector('input[name="vtype"]:checked') || {}).value;

    let ok = true;
    if (!PLATE.test(number)) { $('numberError').classList.remove('hidden'); ok = false; }
    if (!type) { $('typeError').classList.remove('hidden'); ok = false; }
    if (!ok) return;

    const u = firebase.auth().currentUser;
    if (u) {
      SR.vehicle.save(u.uid, number, type); // remembered for this account, setup is not asked again
    } else {
      localStorage.setItem('vehicleNumber', number);
      localStorage.setItem('vehicleType', type);
    }
    location.href = 'splash2.html';
  });

  firebase.auth().onAuthStateChanged((user) => {
    if (!user) { location.replace('login.html'); return; }
    // Prefill with the saved vehicle when changing it
    const saved = SR.vehicle.get(user.uid);
    if (saved && !input.value) {
      input.value = saved.number;
      const r = document.querySelector('input[name="vtype"][value="' + saved.type + '"]');
      if (r) r.checked = true;
    }
  });
})();
