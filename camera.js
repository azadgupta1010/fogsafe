// Drowsy driver detection.
// face-api.js (about 650 KB) and its models are only downloaded when the driver turns the camera on.
(function () {
  'use strict';

  const { $, toast, loadScript } = SR;

  const FACE_API = 'https://cdn.jsdelivr.net/npm/face-api.js@0.22.2/dist/face-api.min.js';
  const FIRESTORE = 'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore-compat.js';
  const MODEL_URL = 'models';
  const EYE_CLOSED_RATIO = 0.25;   // average eye height / width below this counts as closed
  const CLOSED_MS = 2000;          // eyes closed this long triggers the alarm
  const LOOP_MS = 600;             // delay between detections
  const LOG_EVERY_MS = 30000;      // at most one Firestore log per 30 s

  let on = false;
  let starting = false;
  let stream = null;
  let timer = null;
  let modelsReady = null;
  let closedSince = 0;
  let lastLog = 0;
  let detectorOptions = null;

  const video = () => $('driverCam');
  const widget = () => $('camWidget');

  function setStatus(text, cls) {
    $('camStatus').textContent = text;
    widget().classList.toggle('open', cls === 'open');
    widget().classList.toggle('closed', cls === 'closed');
  }

  function setButton(active, label) {
    const b = $('camBtn');
    b.setAttribute('aria-pressed', String(active));
    $('camBtnLabel').textContent = label;
  }

  function loadModels() {
    if (!modelsReady) {
      modelsReady = loadScript(FACE_API).then(() => Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL)
      ])).then(() => {
        detectorOptions = new faceapi.TinyFaceDetectorOptions({ inputSize: 128, scoreThreshold: 0.5 });
      }).catch((e) => { modelsReady = null; throw e; });
    }
    return modelsReady;
  }

  function eyeRatio(eye) {
    const vertical = Math.hypot(eye[1].x - eye[5].x, eye[1].y - eye[5].y);
    const horizontal = Math.hypot(eye[0].x - eye[3].x, eye[0].y - eye[3].y);
    return vertical / horizontal;
  }

  function startAlarm() {
    $('drowsyAlert').classList.add('active');
    SR.sound.start('drowsy');
    if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) {
      navigator.vibrate([400, 150, 400]);
    }
    logEvent();
  }

  function stopAlarm() {
    $('drowsyAlert').classList.remove('active');
    SR.sound.stop();
  }

  async function logEvent() {
    const now = Date.now();
    if (now - lastLog < LOG_EVERY_MS) return;
    lastLog = now;
    try {
      const user = firebase.auth().currentUser;
      if (!user) return;
      await loadScript(FIRESTORE);
      await firebase.firestore().collection('drowsyEvents').add({
        uid: user.uid,
        timestamp: firebase.firestore.FieldValue.serverTimestamp(),
        type: 'Drowsiness Detected'
      });
    } catch (e) {
      console.warn('Could not log drowsy event', e);
    }
  }

  async function detectLoop() {
    if (!on) return;
    const v = video();
    try {
      if (!document.hidden && v.readyState >= 2) {
        const result = await faceapi.detectSingleFace(v, detectorOptions).withFaceLandmarks(true);
        if (!on) return;
        if (!result) {
          closedSince = 0;
          stopAlarm();
          setStatus('No face');
        } else {
          const ratio = (eyeRatio(result.landmarks.getLeftEye()) + eyeRatio(result.landmarks.getRightEye())) / 2;
          if (ratio < EYE_CLOSED_RATIO) {
            if (!closedSince) closedSince = Date.now();
            setStatus('Eyes closed', 'closed');
            if (Date.now() - closedSince >= CLOSED_MS) startAlarm();
          } else {
            closedSince = 0;
            stopAlarm();
            setStatus('Eyes open', 'open');
          }
        }
      }
    } catch (e) {
      console.warn('Detection error', e);
    }
    timer = setTimeout(detectLoop, LOOP_MS);
  }

  async function start() {
    if (starting || on) return;
    starting = true;
    setButton(true, 'Starting');
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false
      });
      video().srcObject = stream;
      widget().classList.remove('hidden');
      setStatus('Loading');
      await loadModels();
      on = true;
      setButton(true, 'Stop');
      setStatus('Searching');
      detectLoop();
    } catch (e) {
      console.error('Camera start failed', e);
      cleanup();
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError');
      const busy = e && e.name === 'NotReadableError';
      toast(denied ? 'Camera permission denied.'
        : busy ? 'The camera is busy. Stop the Dashcam first, or close other camera apps.'
          : 'Could not start the drowsiness detector.', 'error', 4500);
    } finally {
      starting = false;
    }
  }

  function cleanup() {
    on = false;
    clearTimeout(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video().srcObject = null;
    widget().classList.add('hidden');
    widget().classList.remove('open', 'closed');
    closedSince = 0;
    stopAlarm();
    setButton(false, 'Drowsy');
  }

  function toggle() {
    if (on) cleanup(); else start();
  }

  window.addEventListener('pagehide', cleanup);
  window.DrowsyCam = { toggle };
})();
