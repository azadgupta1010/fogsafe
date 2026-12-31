(function () {
  'use strict';
  const { $, setLoading, friendlyAuthError } = SR;
  const form = $('registerForm');
  const btn = $('registerBtn');
  const errBox = $('formError');

  function showError(msg) {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake');
  }
  function clearError() { errBox.classList.add('hidden'); }

  // Vehicle already set up on this account -> go straight to the map, otherwise ask once
  function goNext(user) {
    location.replace(SR.vehicle.activate(user.uid) ? 'index.html' : 'vehicleInput.html');
  }

  // Password strength: length, upper case, digit, symbol
  function strength(pw) {
    let s = 0;
    if (pw.length >= 8) s++;
    if (/[A-Z]/.test(pw)) s++;
    if (/[0-9]/.test(pw)) s++;
    if (/[^A-Za-z0-9]/.test(pw)) s++;
    return s;
  }
  const levels = [
    { w: '12%', c: '#ff4d5e' },
    { w: '35%', c: '#ff4d5e' },
    { w: '60%', c: '#ffb020' },
    { w: '80%', c: '#2ee59d' },
    { w: '100%', c: '#2ee59d' }
  ];
  $('password').addEventListener('input', (e) => {
    const v = e.target.value;
    const lv = v ? levels[strength(v)] : { w: '0', c: 'transparent' };
    const bar = $('strengthBar');
    bar.style.width = lv.w;
    bar.style.background = lv.c;
    checkMatch();
  });

  function checkMatch() {
    const p = $('password').value;
    const c = $('confirmPassword').value;
    const bad = !!(p && c && p !== c);
    $('matchError').classList.toggle('hidden', !bad);
    return !bad;
  }
  $('confirmPassword').addEventListener('input', checkMatch);

  $('togglePw').addEventListener('click', () => {
    const type = $('password').type === 'password' ? 'text' : 'password';
    $('password').type = type;
    $('confirmPassword').type = type;
    $('togglePw').innerHTML = SR.icon(type === 'text' ? 'eyeOff' : 'eye', 20);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();
    const email = $('email').value.trim();
    const password = $('password').value;
    const confirm = $('confirmPassword').value;

    if (!email || !password) return showError('Please fill in all fields.');
    if (password !== confirm) return showError("Passwords don't match.");
    if (!$('terms').checked) return showError('Please accept the Terms of Service to continue.');

    setLoading(btn, true);
    try {
      const cred = await firebase.auth().createUserWithEmailAndPassword(email, password);
      $('formOk').classList.remove('hidden');
      setTimeout(() => goNext(cred.user), 900);
    } catch (err) {
      showError(friendlyAuthError(err));
      setLoading(btn, false);
    }
  });

  document.querySelectorAll('.social-btn').forEach((b) => {
    b.addEventListener('click', async () => {
      clearError();
      b.disabled = true;
      try {
        const res = await socialLogin(b.dataset.provider);
        goNext(res.user);
      } catch (err) {
        showError(friendlyAuthError(err));
        b.disabled = false;
      }
    });
  });

  firebase.auth().onAuthStateChanged((user) => { if (user) goNext(user); });
})();
