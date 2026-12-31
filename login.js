(function () {
  'use strict';
  const { $, toast, setLoading, friendlyAuthError } = SR;
  const form = $('loginForm');
  const btn = $('loginBtn');
  const errBox = $('loginError');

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

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();
    const email = $('email').value.trim();
    const password = $('password').value;
    if (!email || !password) return showError('Please enter your email and password.');

    setLoading(btn, true);
    try {
      const cred = await firebase.auth().signInWithEmailAndPassword(email, password);
      goNext(cred.user);
    } catch (err) {
      showError(friendlyAuthError(err));
      setLoading(btn, false);
    }
  });

  $('togglePw').addEventListener('click', () => {
    const pw = $('password');
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    $('togglePw').innerHTML = SR.icon(show ? 'eyeOff' : 'eye', 20);
  });

  $('forgotBtn').addEventListener('click', async () => {
    const email = $('email').value.trim();
    if (!email) return showError('Enter your email above first, then tap "Forgot password?".');
    clearError();
    try {
      await firebase.auth().sendPasswordResetEmail(email);
      toast('Password reset link sent to ' + email, 'ok', 4500);
    } catch (err) {
      showError(friendlyAuthError(err));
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

  // Already signed in: skip the form
  firebase.auth().onAuthStateChanged((user) => { if (user) goNext(user); });
})();
