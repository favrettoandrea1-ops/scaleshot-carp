import './styles.css';
import { CameraAnalyzer, captureSmartBurst } from './engine/cameraEngine.js';
import { AcousticTrigger, VoiceDirector } from './engine/voiceDirector.js';
import { readImageExif } from './engine/exifReader.js';
import { buildWindyUrl, fetchCatchWeather, getCurrentPosition } from './engine/weatherService.js';
import {
  compareScaleSignatures,
  estimateCarpWeightKg,
  extractScaleSignature,
  loadImage,
  renderMatchVerificationCanvas,
} from './engine/scaleIdEngine.js';
import {
  appendCaptureToCarp,
  createCarpFromCapture,
  deleteCarp,
  exportArchiveJson,
  getAllCarps,
  importArchiveJson,
} from './storage/archiveDb.js';
import { DEMO_PHOTOS, seedDemoArchive } from './ui/demoData.js';
import { FlankCropper } from './ui/cropper.js';
import { renderGrowthChartSvg } from './ui/growthChart.js';
import { DEFAULT_ARCHIVE_FILTERS, filterAndSortArchive } from './ui/archiveFilters.js';

// ==================== APP STATE ====================
const state = {
  activeTab: 'camera',
  nightVision: false,
  voiceEnabled: true,

  // Camera state
  cameraActive: false,
  facingMode: 'user',
  triggerMode: 'auto', // 'auto' | 'whistle' | 'timer'
  prepSeconds: 10, // 10s / 15s / 20s preparation countdown for moving carp
  burstCount: 10, // 6 / 10 / 14 shots spread across 3s / 5s / 7s
  burstIntervalMs: 500,
  softLightOn: false,
  capturing: false,
  stream: null,
  analysisRaf: null,
  stableSince: 0,
  autoCooldownUntil: 0,

  // Carp-Care Timer
  timerRunning: false,
  timerStartMs: 0,
  timerInterval: null,
  lastSpokenMilestone: 0,

  // Burst review
  burstFrames: [],
  selectedBurstIdx: 0,
  lastBurstWeather: null,
  lastBurstTime: null,

  // ScaleID state
  currentTrophyDataUrl: null,
  currentImageEl: null,
  currentFlank: 'left',
  flipHeadRight: false,
  currentSignature: null,
  currentWeather: null,
  currentCoords: null,
  autoEstimate: null,
  selectedEstimateKg: null,
  showMatchLines: true,
  lastMatches: [],
  selectedMatchIdx: 0,
  blinkMode: false,

  // Archive cache & filters
  carps: [],
  archiveFilters: { ...DEFAULT_ARCHIVE_FILTERS },
};

const analyzer = new CameraAnalyzer();
const voice = new VoiceDirector();
let whistleTrigger = null;
let cropper = null;

// ==================== DOM HELPERS ====================
const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 2800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), duration);
}

function downloadDataUrl(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Loads an image file (Gallery, Google Photos, or Native Camera capture)
 * and downscales huge 12-48MP smartphone photos to crisp HD (max 1600px) so mobile RAM & IndexedDB stay fast.
 */
async function fileToDataUrl(file) {
  const rawUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  try {
    const img = await loadImage(rawUrl);
    const maxDim = 1600;
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (sw <= maxDim && sh <= maxDim) return rawUrl;

    const scale = maxDim / Math.max(sw, sh);
    const c = document.createElement('canvas');
    c.width = Math.round(sw * scale);
    c.height = Math.round(sh * scale);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.88);
  } catch {
    return rawUrl;
  }
}

function formatMMSS(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==================== NAVIGATION & GLOBAL TOGGLES ====================
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  $(`view-${tab}`).classList.add('active');
  document.querySelector(`.nav-btn[data-tab="${tab}"]`)?.classList.add('active');

  if (tab === 'archive') {
    refreshArchiveUI();
  }
}

function toggleVoice() {
  state.voiceEnabled = !state.voiceEnabled;
  voice.enabled = state.voiceEnabled;
  const btn = $('btn-voice-toggle');
  btn.classList.toggle('active', state.voiceEnabled);
  btn.setAttribute('aria-pressed', String(state.voiceEnabled));
  showToast(state.voiceEnabled ? 'Guida vocale attiva' : 'Guida vocale disattivata');
}

function toggleNightVision() {
  state.nightVision = !state.nightVision;
  document.body.classList.toggle('night-vision', state.nightVision);
  const btn = $('btn-night-vision');
  btn.classList.toggle('active', state.nightVision);
  btn.setAttribute('aria-pressed', String(state.nightVision));
  showToast(state.nightVision ? 'Modalità Notte attiva (rosso antiriflesso)' : 'Modalità Giorno attiva');
}

// ==================== CARP-CARE SAFETY TIMER ====================
function startCarpCareTimer() {
  if (state.timerRunning) return;
  state.timerRunning = true;
  state.timerStartMs = Date.now();
  state.lastSpokenMilestone = 0;
  const lbl = $('timer-btn-label');
  if (lbl) lbl.textContent = 'Azzera Timer';
  updateCarpCareTimer();
  state.timerInterval = setInterval(updateCarpCareTimer, 500);
}

function stopCarpCareTimer() {
  state.timerRunning = false;
  clearInterval(state.timerInterval);
  state.timerInterval = null;
  $('timer-digits').textContent = '00:00';
  $('carpcare-timer').className = 'carpcare-pill safe';
  const lbl = $('timer-btn-label');
  if (lbl) lbl.textContent = 'Carp-Care';
}

function updateCarpCareTimer() {
  const elapsedSec = Math.floor((Date.now() - state.timerStartMs) / 1000);
  const formatted = formatMMSS(elapsedSec);
  $('timer-digits').textContent = formatted;
  const lbl = $('timer-btn-label');
  if (lbl && !state.cameraActive) {
    lbl.textContent = `Carp-Care ${formatted}`;
  }
  const pill = $('carpcare-timer');

  if (elapsedSec >= 75) {
    pill.className = 'carpcare-pill alert';
  } else if (elapsedSec >= 45) {
    pill.className = 'carpcare-pill warn';
  } else {
    pill.className = 'carpcare-pill safe';
  }

  for (const milestone of [30, 60, 90, 120]) {
    if (elapsedSec >= milestone && state.lastSpokenMilestone < milestone) {
      state.lastSpokenMilestone = milestone;
      if (milestone === 30) voice.speak('30 secondi fuori dall acqua');
      else if (milestone === 60) voice.speak('60 secondi, preparati al rilascio', { force: true });
      else if (milestone >= 90) voice.speak('Attenzione, oltre 90 secondi, rimetti subito in acqua la carpa', { force: true });
    }
  }
}

// ==================== SOLOSHOT CAMERA ENGINE ====================
function isLandscapeViewport() {
  return window.innerWidth > window.innerHeight;
}

function updateFlipCamLabel() {
  const lbl = $('flip-cam-label');
  if (lbl) lbl.textContent = state.facingMode === 'user' ? 'Front' : 'Retro';
}

async function requestResilientCameraStream(facingMode) {
  const landscape = isLandscapeViewport();
  const idealW = landscape ? 1920 : 1080;
  const idealH = landscape ? 1080 : 1920;
  const attempts = [
    { video: { facingMode: { exact: facingMode }, width: { ideal: idealW }, height: { ideal: idealH } }, audio: false },
    { video: { facingMode: { exact: facingMode } }, audio: false },
    { video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
    { video: { facingMode }, audio: false },
    { video: true, audio: false },
  ];
  let lastErr = null;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        throw err;
      }
    }
  }
  throw lastErr || new Error('Camera unavailable');
}

async function startCamera({ silent = false } = {}) {
  const wasTimerRunning = state.timerRunning;
  stopCamera({ keepTimer: silent && wasTimerRunning });
  $('camera-error-msg').classList.add('hidden');

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('camera-error-msg').textContent =
      'Fotocamera live non supportata in questo browser: usa "Camera Nativa" o "Galleria / Foto" qui sopra.';
    $('camera-error-msg').classList.remove('hidden');
    return;
  }

  try {
    const stream = await requestResilientCameraStream(state.facingMode);

    state.stream = stream;
    state.cameraActive = true;
    const video = $('camera-video');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.muted = true;
    video.srcObject = stream;
    video.classList.toggle('mirrored', state.facingMode === 'user');
    await video.play();
    updateFlipCamLabel();

    const stage = $('camera-stage');
    stage.classList.remove('is-idle');
    stage.classList.add('is-live');
    $('camera-placeholder').classList.add('hidden');
    $('live-hud-layer').classList.remove('hidden');
    analyzer.reset();
    // 6s grace delay so Auto-Stabilità lets you walk calmly from tripod to mat
    state.autoCooldownUntil = Date.now() + (silent ? 2500 : 6000);
    if (!wasTimerRunning || !silent) {
      startCarpCareTimer();
    }

    if (!silent) {
      voice.speak('Fotocamera pronta. Posizionati con calma con la carpa nel riquadro.', { force: true });
    }
    startAnalysisLoop();

    if (state.triggerMode === 'whistle') {
      await ensureWhistleTrigger(true);
    }
  } catch (err) {
    const name = err?.name || 'errore';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      $('camera-error-msg').textContent =
        'Permesso fotocamera bloccato dal telefono/browser. Abilita Fotocamera nelle impostazioni del browser per questo sito, oppure usa subito "Camera Nativa".';
    } else {
      $('camera-error-msg').textContent =
        `Fotocamera live non disponibile (${name}). Usa "Camera Nativa" o "Galleria / Foto" qui sopra.`;
    }
    $('camera-error-msg').classList.remove('hidden');
  }
}

function stopCamera({ keepTimer = false } = {}) {
  if (state.analysisRaf) cancelAnimationFrame(state.analysisRaf);
  state.analysisRaf = null;
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  state.cameraActive = false;
  const stage = $('camera-stage');
  if (stage) {
    stage.classList.remove('is-live');
    stage.classList.add('is-idle');
  }
  $('live-hud-layer')?.classList.add('hidden');
  $('camera-placeholder')?.classList.remove('hidden');
  if (!keepTimer) {
    ensureWhistleTrigger(false);
  }
}

async function flipCamera() {
  state.facingMode = state.facingMode === 'user' ? 'environment' : 'user';
  updateFlipCamLabel();
  if (state.cameraActive) {
    await startCamera({ silent: true });
  }
  showToast(state.facingMode === 'user' ? 'Fotocamera frontale (Self-Take)' : 'Fotocamera posteriore');
}

async function toggleScreenOrientation() {
  const btn = $('btn-rotate-app');
  const currentlyLandscape = isLandscapeViewport();

  // If already in fullscreen or locked, unlock & return to free auto-rotation
  if (state.orientationLocked) {
    try {
      screen.orientation?.unlock?.();
    } catch {
      // ignore
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      // ignore
    }
    state.orientationLocked = false;
    btn?.classList.remove('active');
    btn?.setAttribute('aria-pressed', 'false');
    showToast('Rotazione libera riattivata (ruota il telefono come preferisci)');
    return;
  }

  const target = currentlyLandscape ? 'portrait' : 'landscape';
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    }
    if (screen.orientation?.lock) {
      await screen.orientation.lock(target);
      state.orientationLocked = true;
      btn?.classList.add('active');
      btn?.setAttribute('aria-pressed', 'true');
      showToast(target === 'landscape' ? 'Vista orizzontale attiva (tocca Ruota per sbloccare)' : 'Vista verticale attiva');
      return;
    }
  } catch {
    // Fallback when OS/browser (e.g. iOS Safari) forbids JS orientation lock
  }

  showToast('Ruota liberamente il telefono in orizzontale (controlla che il blocco rotazione del telefono sia spento)');
}

async function toggleSoftLight() {
  state.softLightOn = !state.softLightOn;
  $('btn-soft-light').classList.toggle('active', state.softLightOn);

  // Try hardware torch first on rear camera
  let usedHardwareTorch = false;
  if (state.stream && state.facingMode === 'environment') {
    const track = state.stream.getVideoTracks()[0];
    const caps = track?.getCapabilities?.();
    if (caps && caps.torch) {
      try {
        await track.applyConstraints({ advanced: [{ torch: state.softLightOn }] });
        usedHardwareTorch = true;
      } catch {
        usedHardwareTorch = false;
      }
    }
  }

  // Fallback to warm screen fill-light ring (great for front camera at night!)
  if (!usedHardwareTorch) {
    $('soft-light-overlay').classList.toggle('on', state.softLightOn);
  } else {
    $('soft-light-overlay').classList.remove('on');
  }

  showToast(
    state.softLightOn
      ? usedHardwareTorch
        ? 'Torcia LED attivata'
        : 'Luce morbida schermo attiva'
      : 'Luce spenta'
  );
}

async function ensureWhistleTrigger(enable) {
  if (!enable) {
    if (whistleTrigger) {
      whistleTrigger.stop();
      whistleTrigger = null;
    }
    $('whistle-meter-wrap').classList.add('hidden');
    return;
  }

  $('whistle-meter-wrap').classList.remove('hidden');
  if (!whistleTrigger) {
    whistleTrigger = new AcousticTrigger(
      () => {
        if (state.cameraActive && !state.capturing && state.activeTab === 'camera') {
          showToast('Fischio rilevato — avvio raffica!');
          triggerSmartBurst();
        }
      },
      (lvl) => {
        $('whistle-fill').style.width = `${lvl}%`;
      }
    );
  }
  const ok = await whistleTrigger.start();
  if (!ok) {
    showToast('Microfono non autorizzato per il fischio — usa Auto-Stabilità');
  }
}

function startAnalysisLoop() {
  let lastEval = 0;
  const ringCircumference = 213.6;

  const step = (ts) => {
    if (!state.cameraActive) return;
    if (ts - lastEval >= 110 && !state.capturing) {
      lastEval = ts;
      const video = $('camera-video');
      const res = analyzer.analyzeSource(video);
      if (res) {
        $('metric-stability').textContent = `${res.stability}%`;
        $('metric-sharpness').textContent = `${res.sharpness}`;
        $('framing-text').textContent = res.framingLabel;

        const dot = $('framing-dot');
        if (res.framingCode === 'ok') dot.className = 'status-dot ok';
        else if (res.framingCode === 'too_dark' || res.framingCode === 'overexposed') dot.className = 'status-dot alert';
        else dot.className = 'status-dot warn';

        if (res.voiceCue && Date.now() > state.autoCooldownUntil) {
          voice.speak(res.voiceCue, { cooldownMs: 4400 });
        }

        // Auto-Stability Hands-Free Shutter Logic
        if (state.triggerMode === 'auto' && Date.now() > state.autoCooldownUntil) {
          const isReady = res.framingCode === 'ok' && res.stability >= 82 && res.sharpness >= 20;
          if (isReady) {
            if (!state.stableSince) state.stableSince = Date.now();
            const heldMs = Date.now() - state.stableSince;
            const pct = Math.min(1, heldMs / 900);
            $('stability-lock-badge').classList.remove('hidden');
            $('stability-ring-fg').style.strokeDashoffset = String(ringCircumference * (1 - pct));
            $('stability-lock-text').textContent = pct >= 0.9 ? 'RAFFICA' : 'FERMO';

            if (heldMs >= 900) {
              state.stableSince = 0;
              $('stability-lock-badge').classList.add('hidden');
              triggerSmartBurst();
            }
          } else {
            state.stableSince = 0;
            $('stability-lock-badge').classList.add('hidden');
          }
        } else {
          state.stableSince = 0;
          $('stability-lock-badge').classList.add('hidden');
        }
      }
    }
    state.analysisRaf = requestAnimationFrame(step);
  };

  state.analysisRaf = requestAnimationFrame(step);
}

async function triggerSmartBurst() {
  if (state.capturing) return;
  if (!state.cameraActive) {
    await startCamera();
    return;
  }

  state.capturing = true;
  const shutterBtn = $('btn-shutter');
  shutterBtn.classList.add('capturing');

  // Start capturing GPS + live weather silently in parallel while photographing
  const now = new Date();
  const nowDate = now.toISOString().slice(0, 10);
  const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  state.lastBurstTime = nowTime;
  state.lastBurstWeather = null;
  const weatherPromise = getCurrentPosition(6000)
    .then((pos) => (pos ? fetchCatchWeather({ lat: pos.lat, lon: pos.lon, date: nowDate, time: nowTime }) : null))
    .catch(() => null);

  if (state.triggerMode === 'timer') {
    const prep = state.prepSeconds;
    for (let s = prep; s >= 1; s--) {
      $('shutter-label').textContent = `${s}s`;
      if (s === prep) voice.speak(`${prep} secondi, prendi con calma la carpa`, { force: true });
      else if (s === 5) voice.speak('5 secondi', { force: true });
      else if (s === 3) voice.speak('3, 2, 1, tieni la carpa!', { force: true });
      await new Promise((r) => setTimeout(r, 1000));
    }
  } else {
    const durSec = Math.round((state.burstCount * state.burstIntervalMs) / 1000);
    voice.speak(`Inizio raffica ${durSec} secondi, tieni bene la carpa!`, { force: true });
  }

  const totalShots = state.burstCount;
  $('shutter-label').textContent = `1/${totalShots}`;
  const frames = await captureSmartBurst($('camera-video'), {
    count: totalShots,
    intervalMs: state.burstIntervalMs,
    mirror: state.facingMode === 'user',
    onFrame: (idx, total) => {
      $('shutter-label').textContent = `${idx}/${total}`;
      voice.playShutterTone();
    },
  });

  state.lastBurstWeather = await Promise.race([
    weatherPromise,
    new Promise((r) => setTimeout(() => r(null), 900)),
  ]);

  state.burstFrames = frames.slice(0, 3); // Keep Top 3 sharpest across the prolonged burst
  state.selectedBurstIdx = 0;
  state.capturing = false;
  state.autoCooldownUntil = Date.now() + 9000;
  shutterBtn.classList.remove('capturing');
  $('shutter-label').textContent = 'SCATTA';

  voice.speak('Fatto! 3 scatti nitidi scelti dalla raffica. Rilascia la carpa in acqua!', { force: true });
  renderBurstDrawer();
}

function renderBurstDrawer() {
  const grid = $('burst-grid');
  grid.innerHTML = '';

  state.burstFrames.forEach((f, idx) => {
    const item = document.createElement('div');
    item.className = `burst-item ${idx === state.selectedBurstIdx ? 'selected' : ''}`;
    item.innerHTML = `
      <span class="burst-badge">${idx === 0 ? '★ MIGLIORE' : `#${idx + 1}`}</span>
      <img src="${f.dataUrl}" alt="Scatto ${idx + 1}" />
      <div class="burst-meta">
        <span>Nitidezza ${f.sharpnessScore}</span>
        <span>Score ${f.totalScore}</span>
      </div>
    `;
    item.addEventListener('click', () => {
      state.selectedBurstIdx = idx;
      renderBurstDrawer();
    });
    grid.appendChild(item);
  });

  $('burst-panel').classList.remove('hidden');
  $('burst-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ==================== WEATHER & WINDY HELPERS ====================
function renderWeatherBox(weather, statusMsg) {
  const sub = $('weather-subtitle');
  const metrics = $('weather-metrics');
  const windyLink = $('link-open-windy');

  if (weather) {
    const pText = weather.pressureHpa
      ? `${weather.pressureHpa} hPa ${weather.pressureArrow || ''} ${weather.pressureTrend || ''}`.trim()
      : '-- hPa';
    const wText = weather.windKmh != null
      ? `${weather.windArrow || ''} ${weather.windCode} ${weather.windKmh} km/h${weather.gustsKmh ? ` (raff. ${weather.gustsKmh})` : ''}`
      : '--';
    const tText = `${weather.tempC != null ? `${weather.tempC}°C` : '--'} · ${weather.condition || ''}`;

    $('w-pressure').textContent = pText;
    $('w-wind').textContent = wText;
    $('w-temp').textContent = tText;
    sub.textContent = `${weather.date} ${weather.time || ''} · ${weather.source || 'ECMWF'}`;
    metrics.classList.remove('hidden');

    if (weather.windyUrl || (Number.isFinite(weather.lat) && Number.isFinite(weather.lon))) {
      windyLink.href = weather.windyUrl || buildWindyUrl(weather.lat, weather.lon);
      windyLink.classList.remove('hidden');
    } else {
      windyLink.classList.add('hidden');
    }
  } else {
    metrics.classList.add('hidden');
    if (state.currentCoords) {
      windyLink.href = buildWindyUrl(state.currentCoords.lat, state.currentCoords.lon);
      windyLink.classList.remove('hidden');
    } else {
      windyLink.classList.add('hidden');
    }
    sub.textContent = statusMsg || 'Premi "Aggiorna Meteo" per rilevare pressione, vento e link Windy sulla posizione attuale.';
  }
}

async function refreshWeatherForCurrentCatch({ silent = false } = {}) {
  const btn = $('btn-fetch-weather');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Rilevo…';
  }

  try {
    let coords = state.currentCoords;
    if (!coords) {
      coords = await getCurrentPosition(7000);
      if (coords) state.currentCoords = coords;
    }

    if (!coords) {
      renderWeatherBox(
        null,
        'Posizione GPS non disponibile (o negata). Attiva il GPS sul telefono per pressione, vento e Windy.'
      );
      if (!silent) showToast('Attiva il GPS per rilevare pressione e direzione del vento');
      return null;
    }

    const date = $('field-date').value || new Date().toISOString().slice(0, 10);
    const time = $('field-time').value || `${String(new Date().getHours()).padStart(2, '0')}:00`;
    const weather = await fetchCatchWeather({ lat: coords.lat, lon: coords.lon, date, time });
    state.currentWeather = weather;
    renderWeatherBox(weather);
    if (!silent && weather) {
      showToast(`Meteo rilevato: ${weather.pressureHpa} hPa ${weather.pressureArrow}, vento ${weather.windCode} ${weather.windKmh} km/h`);
    }
    return weather;
  } catch {
    renderWeatherBox(
      null,
      'Offline o meteo non raggiungibile ora — le coordinate sono salvate, potrai aggiornare appena torna campo.'
    );
    if (!silent) showToast('Sei offline: impossibile scaricare il meteo ora');
    return null;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Aggiorna Meteo';
    }
  }
}

// ==================== SCALEID WORKFLOW ====================
async function loadPhotoIntoScaleId(dataUrl, { roi, flank = 'left', autoAnalyze = false, prefill, exif, weather } = {}) {
  try {
    const img = await loadImage(dataUrl);
    state.currentTrophyDataUrl = dataUrl;
    state.currentImageEl = img;
    state.currentFlank = flank;
    state.flipHeadRight = false;
    state.currentSignature = null;
    state.currentWeather = weather || prefill?.weather || null;
    state.currentCoords =
      Number.isFinite(exif?.lat) && Number.isFinite(exif?.lon)
        ? { lat: exif.lat, lon: exif.lon }
        : Number.isFinite(state.currentWeather?.lat) && Number.isFinite(state.currentWeather?.lon)
          ? { lat: state.currentWeather.lat, lon: state.currentWeather.lon }
          : null;

    // Sync flank buttons
    document.querySelectorAll('#seg-flank .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.val === flank);
    });
    $('btn-flip-head').textContent = 'Testa: SX ⇄';

    $('cropper-empty').classList.add('hidden');
    $('cropper-canvas').classList.remove('hidden');
    $('btn-run-scaleid').disabled = false;
    if ($('btn-rotate-photo')) $('btn-rotate-photo').disabled = false;
    $('scaleid-results').classList.add('hidden');
    $('save-catch-card').classList.add('hidden');

    cropper.setImage(img, roi);
    switchTab('scaleid');

    const now = new Date();
    const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    // Reset form defaults (prioritize EXIF original date/time when available!)
    $('field-linked-carp-id').value = '';
    $('field-date').value = exif?.date || prefill?.date || now.toISOString().slice(0, 10);
    $('field-time').value = exif?.time || prefill?.time || nowTime;
    $('field-weight').value = prefill?.weightKg || '';
    $('field-lake').value = prefill?.lake || '';
    $('field-bait').value = prefill?.bait || '';
    $('field-notes').value = prefill?.notes || '';
    $('field-name').value = prefill?.name || '';
    setSaveModeNew();

    if (state.currentWeather) {
      renderWeatherBox(state.currentWeather);
    } else if (state.currentCoords) {
      renderWeatherBox(null, 'GPS letto dai metadati della foto — scarico meteo storico…');
      refreshWeatherForCurrentCatch({ silent: true });
    } else {
      renderWeatherBox(null);
      // Try automatic live GPS weather fetch quietly in background
      refreshWeatherForCurrentCatch({ silent: true });
    }

    if (autoAnalyze) {
      await runScaleIdAnalysis();
    }
  } catch (err) {
    showToast('Impossibile leggere l immagine selezionata');
  }
}

async function rotateCurrentPhoto90() {
  if (!state.currentImageEl) return;
  const img = state.currentImageEl;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return;

  const canvas = document.createElement('canvas');
  canvas.width = h;
  canvas.height = w;
  const ctx = canvas.getContext('2d');
  ctx.translate(h / 2, w / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);

  const rotatedUrl = canvas.toDataURL('image/jpeg', 0.92);
  const rotatedImg = await loadImage(rotatedUrl);
  state.currentTrophyDataUrl = rotatedUrl;
  state.currentImageEl = rotatedImg;
  state.currentSignature = null;

  cropper.setImage(rotatedImg);
  $('scaleid-results').classList.add('hidden');
  $('save-catch-card').classList.add('hidden');
  updateWeightEstimateUI(null);
  showToast('Foto ruotata di 90°');
}

async function runScaleIdAnalysis() {
  if (!state.currentImageEl) return;
  const btn = $('btn-run-scaleid');
  btn.disabled = true;
  btn.textContent = 'Analisi squame…';

  // Let browser repaint before heavy CV pass
  await new Promise((r) => setTimeout(r, 30));

  try {
    const roi = cropper.getRoi();
    const sig = extractScaleSignature(state.currentImageEl, roi, {
      flipHorizontal: state.flipHeadRight,
    });
    state.currentSignature = sig;

    const carps = await getAllCarps();
    state.carps = carps;

    const candidates = [];
    for (const carp of carps) {
      const sameFlankSigs = carp.signatures?.[state.currentFlank] || [];
      let bestMatch = null;
      let bestRefSig = null;

      for (const refSig of sameFlankSigs) {
        const res = compareScaleSignatures(sig, refSig);
        if (!bestMatch || res.score > bestMatch.score) {
          bestMatch = res;
          bestRefSig = refSig;
        }
      }

      if (bestMatch) {
        candidates.push({
          carp,
          refSig: bestRefSig,
          ...bestMatch,
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    state.lastMatches = candidates;
    state.selectedMatchIdx = 0;

    $('sig-meta').textContent = `${sig.keypoints.length} keypoint squame · Fianco ${
      state.currentFlank === 'left' ? 'SX' : 'DX'
    }`;

    renderScaleIdMatches();
    $('scaleid-results').classList.remove('hidden');
    $('save-catch-card').classList.remove('hidden');

    if (candidates[0] && candidates[0].score >= 70) {
      linkFormToCarp(candidates[0].carp);
      showToast(`Probabile ricattura: ${candidates[0].carp.name} (${candidates[0].score}%)`);
    } else {
      setSaveModeNew();
    }

    $('scaleid-results').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analizza Squame';
  }
}

async function renderScaleIdMatches() {
  const listEl = $('match-list');
  listEl.innerHTML = '';

  if (state.lastMatches.length === 0) {
    listEl.innerHTML = `
      <div class="muted small" style="padding:8px 2px;">
        Nessun esemplare in archivio con il <strong>Fianco ${state.currentFlank === 'left' ? 'SX' : 'DX'}</strong> registrato. Salva questa cattura qui sotto per iniziare il tuo archivio biometrico (oppure carica le 2 carpe demo sopra).
      </div>
    `;
    $('verify-box').classList.add('hidden');
    return;
  }

  state.lastMatches.slice(0, 5).forEach((m, idx) => {
    const lastCap = m.carp.captures?.[m.carp.captures.length - 1];
    const row = document.createElement('div');
    row.className = `match-row ${idx === state.selectedMatchIdx ? 'active' : ''}`;
    row.innerHTML = `
      <img class="match-thumb" src="${m.carp.coverPhotoUrl}" alt="${escapeHtml(m.carp.name)}" />
      <div class="match-info">
        <h4>${escapeHtml(m.carp.name)}</h4>
        <p>${m.label} · Ultimo peso: <strong class="mono">${Number(m.carp.latestWeightKg || 0).toFixed(1)} kg</strong> (${lastCap?.date || '—'})</p>
        <p class="mono" style="margin-top:3px;font-size:0.72rem;">Keypoint coerenti: ${m.breakdown.inlierCount} · Allineamento: ${m.breakdown.edgeScore}%</p>
      </div>
      <div class="match-row-actions">
        <span class="score-pill ${m.confidence}">${m.score}%</span>
        <button type="button" class="btn btn-sm ${m.confidence === 'high' ? 'btn-primary' : 'btn-secondary'} btn-link-this">
          È questa carpa
        </button>
      </div>
    `;

    row.addEventListener('click', (e) => {
      if (e.target.closest('.btn-link-this')) {
        linkFormToCarp(m.carp);
        $('save-catch-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        showToast(`Collegata a "${m.carp.name}" — inserisci il nuovo peso e salva`);
        return;
      }
      state.selectedMatchIdx = idx;
      renderScaleIdMatches();
    });

    listEl.appendChild(row);
  });

  const sel = state.lastMatches[state.selectedMatchIdx];
  if (sel && state.currentSignature && sel.refSig) {
    $('verify-box').classList.remove('hidden');
    $('verify-title').textContent = `Confronto squame: Nuova vs "${sel.carp.name}" (${sel.score}%)`;
    $('verify-breakdown').textContent = `Keypoint: ${sel.breakdown.keypointScore}% · Struttura: ${sel.breakdown.edgeScore}% · Macro: ${sel.breakdown.macroScore}%`;

    await renderMatchVerificationCanvas(
      $('verify-canvas'),
      state.currentSignature.cropPreviewUrl,
      sel.refSig.cropPreviewUrl,
      sel.inliers,
      { showLines: state.showMatchLines }
    );

    $('blink-img-a').src = state.currentSignature.cropPreviewUrl;
    $('blink-img-b').src = sel.refSig.cropPreviewUrl;
  }
}

function updateWeightEstimateUI(linkedCarp = null) {
  const roi = cropper ? cropper.getRoi() : null;
  const img = state.currentImageEl;
  const est = estimateCarpWeightKg({
    roi,
    imgWidth: img?.naturalWidth || img?.width || 1600,
    imgHeight: img?.naturalHeight || img?.height || 1000,
    linkedCarp,
    captureDate: $('field-date')?.value || new Date().toISOString().slice(0, 10),
  });
  state.autoEstimate = est;
  state.selectedEstimateKg = null;
  document.querySelectorAll('#size-chips .size-chip').forEach((c) => c.classList.remove('active'));

  const el = $('weight-estimate-text');
  if (el) {
    el.innerHTML = `Non l'hai pesata? Stima automatica: <strong class="mono">~${est.kg.toFixed(1)} kg</strong> (${escapeHtml(est.basis)}). Oppure scegli una taglia rapida:`;
  }
}

function linkFormToCarp(carp) {
  $('field-linked-carp-id').value = carp.id;
  $('field-name').value = carp.name;
  $('field-name').readOnly = true;
  $('field-type').value = carp.type || 'specchi';
  $('field-type').disabled = true;
  if (!$('field-lake').value && carp.lake) $('field-lake').value = carp.lake;

  const badge = $('save-mode-badge');
  badge.className = 'badge badge-linked';
  badge.textContent = `Ricattura di "${carp.name}"`;
  $('btn-unlink-carp').classList.remove('hidden');
  updateWeightEstimateUI(carp);
}

function setSaveModeNew() {
  $('field-linked-carp-id').value = '';
  $('field-name').readOnly = false;
  $('field-type').disabled = false;
  const badge = $('save-mode-badge');
  badge.className = 'badge badge-new';
  badge.textContent = 'Nuovo Esemplare';
  $('btn-unlink-carp').classList.add('hidden');
  updateWeightEstimateUI(null);
}

async function handleSaveCatchSubmit(e) {
  e.preventDefault();
  if (!state.currentTrophyDataUrl || !state.currentSignature) {
    showToast('Analizza prima le squame con ScaleID');
    return;
  }

  const linkedId = $('field-linked-carp-id').value;
  const rawWeightStr = ($('field-weight').value || '').trim().replace(',', '.');
  const parsedWeight = parseFloat(rawWeightStr);
  const hasRealWeight = Number.isFinite(parsedWeight) && parsedWeight > 0;

  let weightKg;
  let weightEstimated = false;
  if (hasRealWeight) {
    weightKg = Math.round(parsedWeight * 10) / 10;
  } else if (Number.isFinite(state.selectedEstimateKg) && state.selectedEstimateKg > 0) {
    weightKg = state.selectedEstimateKg;
    weightEstimated = true;
  } else {
    const fallbackEst = state.autoEstimate || estimateCarpWeightKg({ roi: cropper?.getRoi() });
    weightKg = fallbackEst.kg;
    weightEstimated = true;
  }

  const date = $('field-date').value || new Date().toISOString().slice(0, 10);
  const time = $('field-time').value || '';
  const lake = $('field-lake').value.trim();
  const bait = $('field-bait').value.trim();
  const notes = $('field-notes').value.trim();
  const type = $('field-type').value || 'specchi';

  const typeLabelMap = { specchi: 'Specchi', lineare: 'Lineare', regina: 'Regina', cuoio: 'Cuoio', koi: 'Koi' };
  const autoNum = String((state.carps?.length || 0) + 1).padStart(2, '0');
  const name = $('field-name').value.trim() || `${typeLabelMap[type] || 'Carpa'} #${autoNum}`;

  const captureRecord = {
    id: `cap_${Date.now()}`,
    date,
    time,
    weightKg,
    weightEstimated,
    flank: state.currentFlank,
    lake,
    bait,
    notes,
    weather:
      state.currentWeather ||
      (state.currentCoords
        ? {
            lat: state.currentCoords.lat,
            lon: state.currentCoords.lon,
            windyUrl: buildWindyUrl(state.currentCoords.lat, state.currentCoords.lon),
          }
        : null),
    photoUrl: state.currentTrophyDataUrl,
    signature: state.currentSignature,
  };

  const wLabel = `${weightEstimated ? '~' : ''}${weightKg.toFixed(1)} kg${weightEstimated ? ' (stima)' : ''}`;
  if (linkedId) {
    await appendCaptureToCarp(linkedId, captureRecord);
    showToast(`Ricattura salvata in "${name}" (${wLabel})!`);
  } else {
    await createCarpFromCapture({ name, type, lake, notes }, captureRecord);
    showToast(`Salvata "${name}" (${wLabel}) in archivio!`);
  }

  await refreshArchiveUI();
  switchTab('archive');
}

// ==================== ARCHIVE & DETAIL MODAL ====================
function syncArchiveFilterControls() {
  const bar = $('archive-filters-bar');
  if (!bar) return;
  bar.querySelectorAll('.filter-chip-row[data-filter-group]').forEach((row) => {
    const group = row.dataset.filterGroup;
    const activeVal = state.archiveFilters[group] || 'all';
    row.querySelectorAll('.filter-chip').forEach((chip) => {
      const isActive = chip.dataset.filterValue === activeVal;
      chip.classList.toggle('active', isActive);
      chip.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  });
  const sortSelect = $('archive-sort');
  if (sortSelect && sortSelect.value !== state.archiveFilters.sort) {
    sortSelect.value = state.archiveFilters.sort;
  }
}

function resetArchiveFilters({ preserveSort = true } = {}) {
  state.archiveFilters = {
    ...DEFAULT_ARCHIVE_FILTERS,
    sort: preserveSort ? state.archiveFilters.sort : DEFAULT_ARCHIVE_FILTERS.sort,
  };
  syncArchiveFilterControls();
  renderArchiveView();
}

function renderArchiveView() {
  const carps = state.carps || [];
  const totalCarps = carps.length;
  const grid = $('archive-grid');
  const filtersBar = $('archive-filters-bar');
  const emptyEl = $('archive-empty');
  const noResultsEl = $('archive-no-results');

  grid.innerHTML = '';

  if (totalCarps === 0) {
    $('stat-unique').textContent = '0';
    $('stat-captures').textContent = '0';
    $('stat-recaptures').textContent = '0';
    $('stat-pb').textContent = '-- kg';
    $('stat-avg').textContent = '-- kg';
    $('stat-total').textContent = '-- kg';
    filtersBar?.classList.add('hidden');
    noResultsEl?.classList.add('hidden');
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  filtersBar?.classList.remove('hidden');
  syncArchiveFilterControls();

  const { items, stats, activeFilterCount } = filterAndSortArchive(carps, state.archiveFilters);

  $('stat-unique').textContent = String(stats.uniqueCount);
  $('stat-captures').textContent = String(stats.captureCount);
  $('stat-recaptures').textContent = String(stats.recaptureCount);
  $('stat-pb').textContent = stats.pbKg > 0 ? `${stats.pbKg.toFixed(1)} kg` : '-- kg';
  $('stat-avg').textContent = stats.avgWeightKg > 0 ? `${stats.avgWeightKg.toFixed(1)} kg` : '-- kg';
  $('stat-total').textContent = stats.totalWeightKg > 0 ? `${stats.totalWeightKg.toFixed(1)} kg` : '-- kg';

  const resetBtn = $('btn-reset-filters');
  resetBtn?.classList.toggle('hidden', activeFilterCount === 0);

  const summaryEl = $('archive-filter-summary');
  if (summaryEl) {
    if (activeFilterCount > 0) {
      summaryEl.textContent = `${stats.uniqueCount} di ${totalCarps} esemplari · ${stats.captureCount} ${
        stats.captureCount === 1 ? 'cattura' : 'catture'
      } · filtri (${activeFilterCount})`;
    } else {
      summaryEl.textContent = `${totalCarps} ${totalCarps === 1 ? 'esemplare' : 'esemplari'} · ${stats.captureCount} ${
        stats.captureCount === 1 ? 'cattura' : 'catture'
      }`;
    }
  }

  if (items.length === 0) {
    noResultsEl?.classList.remove('hidden');
    return;
  }
  noResultsEl?.classList.add('hidden');

  items.forEach(({ carp, matchingCaptures, matchingIds, latestMatchingCapture }) => {
    const totalCapCount = carp.captures?.length || 0;
    const matchedCapCount = matchingCaptures.length;
    const displayCap = latestMatchingCapture || carp.captures?.[carp.captures.length - 1];
    const displayWeight = Number(displayCap?.weightKg ?? carp.latestWeightKg ?? 0);
    const isEst = Boolean(displayCap?.weightEstimated);
    const hasLeft = (carp.signatures?.left?.length || 0) > 0;
    const hasRight = (carp.signatures?.right?.length || 0) > 0;
    const latestDate = displayCap?.date || '';
    const wShort =
      displayCap?.weather && Number.isFinite(displayCap.weather.pressureHpa)
        ? `${displayCap.weather.pressureHpa} hPa · ${displayCap.weather.windCode || ''}`
        : '';
    const capLabel =
      activeFilterCount > 0 && matchedCapCount !== totalCapCount
        ? `${matchedCapCount}/${totalCapCount} CATTURE`
        : `${totalCapCount} ${totalCapCount === 1 ? 'CATTURA' : 'CATTURE'}`;

    const card = document.createElement('article');
    card.className = 'carp-card';
    card.innerHTML = `
      <div class="carp-card-img-wrap">
        <img src="${carp.coverPhotoUrl}" alt="${escapeHtml(carp.name)}" loading="lazy" />
        <div class="carp-card-scrim"></div>
        <span class="carp-weight-tag ${isEst ? 'is-est' : ''}">${isEst ? '~' : ''}${displayWeight.toFixed(1)} KG${isEst ? ' STIMA' : ''}</span>
        <div class="carp-card-overlay">
          <h3>${escapeHtml(carp.name)}</h3>
          <div class="carp-card-sub">
            <span>${escapeHtml((carp.type || 'specchi').toUpperCase())}</span>
            ${carp.lake ? `<span>· ${escapeHtml(carp.lake)}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="carp-card-foot">
        <div class="carp-card-stats">
          <span class="mono">${capLabel}</span>
          ${latestDate ? `<span class="mono muted">${escapeHtml(latestDate)}</span>` : ''}
          ${wShort ? `<span class="mono muted">${escapeHtml(wShort)}</span>` : ''}
        </div>
        <div class="flank-chips">
          <span class="flank-chip ${hasLeft ? 'has' : ''}">SX</span>
          <span class="flank-chip ${hasRight ? 'has' : ''}">DX</span>
        </div>
      </div>
    `;
    card.addEventListener('click', () => openCarpModal(carp, activeFilterCount > 0 ? matchingIds : null));
    grid.appendChild(card);
  });
}

async function refreshArchiveUI() {
  const carps = await getAllCarps();
  state.carps = carps;
  renderArchiveView();
}

function formatWeatherLine(w) {
  if (!w) return '';
  const parts = [];
  if (w.pressureHpa) parts.push(`${w.pressureHpa} hPa ${w.pressureArrow || ''}`.trim());
  if (w.windCode && w.windKmh != null) parts.push(`Vento ${w.windArrow || ''} ${w.windCode} ${w.windKmh} km/h`.trim());
  if (w.tempC != null) parts.push(`${w.tempC}°C`);
  if (w.condition) parts.push(w.condition);
  return parts.join(' · ');
}

function openCarpModal(carp, matchingCaptureIds = null) {
  $('modal-carp-name').textContent = carp.name;
  $('modal-carp-meta').textContent = `${carp.type || 'specchi'} · Max ${Number(carp.maxWeightKg || 0).toFixed(
    1
  )} kg · ${carp.captures?.length || 0} catture registrate`;

  const timelineHtml = [...(carp.captures || [])]
    .reverse()
    .map((cap, idx) => {
      const wLine = formatWeatherLine(cap.weather);
      const windyHref = cap.weather?.windyUrl || (Number.isFinite(cap.weather?.lat) ? buildWindyUrl(cap.weather.lat, cap.weather.lon) : '');
      const isEst = Boolean(cap.weightEstimated);
      const isFilterMatch = Boolean(matchingCaptureIds && cap.id && matchingCaptureIds.has(cap.id));
      return `
      <div class="timeline-entry ${isFilterMatch ? 'is-filter-match' : ''}">
        <img src="${cap.photoUrl}" alt="Cattura ${escapeHtml(cap.date)}" />
        <div>
          <h5><span class="mono">${isEst ? '~' : ''}${Number(cap.weightKg || 0).toFixed(1)} kg</span>${isEst ? ' <span class="est-tag">stima</span>' : ''} · ${escapeHtml(cap.date)}${cap.time ? ` <span class="mono small muted">${escapeHtml(cap.time)}</span>` : ''}${isFilterMatch ? ' <span class="match-filter-tag">Nel filtro</span>' : ''}</h5>
          <p>Fianco ${cap.flank === 'right' ? 'DX' : 'SX'}${cap.lake ? ` · ${escapeHtml(cap.lake)}` : ''}${
        cap.bait ? ` · ${escapeHtml(cap.bait)}` : ''
      }</p>
          ${wLine ? `<div class="timeline-weather">${escapeHtml(wLine)}</div>` : ''}
          ${cap.notes ? `<p>${escapeHtml(cap.notes)}</p>` : ''}
          <div class="timeline-actions">
            <button type="button" class="btn btn-sm btn-secondary btn-dl-cap" data-idx="${idx}">Scarica Foto</button>
            ${windyHref ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(windyHref)}" target="_blank" rel="noopener noreferrer">Windy ↗</a>` : ''}
          </div>
        </div>
      </div>
    `;
    })
    .join('');

  $('modal-body').innerHTML = `
    ${renderGrowthChartSvg(carp.captures)}
    <div>
      <h4 style="margin:0 0 10px;font-size:0.95rem;">Storico Foto Ricordo &amp; Meteo</h4>
      <div class="timeline">${timelineHtml}</div>
    </div>
    <div style="display:flex;justify-content:flex-end;padding-top:6px;">
      <button id="btn-delete-carp" class="btn btn-sm btn-danger" type="button">Elimina Esemplare</button>
    </div>
  `;

  const reversedCaps = [...(carp.captures || [])].reverse();
  $('modal-body')
    .querySelectorAll('.btn-dl-cap')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        const cap = reversedCaps[Number(btn.dataset.idx)];
        if (cap?.photoUrl) {
          downloadDataUrl(cap.photoUrl, `${carp.name.replace(/\s+/g, '_')}_${cap.date}.jpg`);
        }
      });
    });

  $('btn-delete-carp').addEventListener('click', async () => {
    await deleteCarp(carp.id);
    closeCarpModal();
    await refreshArchiveUI();
    showToast(`"${carp.name}" eliminata dall'archivio`);
  });

  $('carp-modal').classList.remove('hidden');
}

function closeCarpModal() {
  $('carp-modal').classList.add('hidden');
}

// ==================== DEMO & BACKUP ACTIONS ====================
async function handleLoadDemoArchive() {
  const added = await seedDemoArchive();
  await refreshArchiveUI();
  showToast(
    added > 0
      ? `Caricate ${added} carpe demo ("La Regina del Salice" + "La Lineare")`
      : 'Le 2 carpe demo sono già presenti in archivio'
  );
}

async function handleTestNightRecapture() {
  await seedDemoArchive();
  await refreshArchiveUI();
  await loadPhotoIntoScaleId(DEMO_PHOTOS.reginaNight.url, {
    roi: DEMO_PHOTOS.reginaNight.roi,
    flank: DEMO_PHOTOS.reginaNight.flank,
    autoAnalyze: true,
    prefill: {
      date: new Date().toISOString().slice(0, 10),
      time: '02:40',
      weightKg: 19.1,
      lake: 'Lago Verde — Posta 2 (Notte)',
      bait: 'Squid & Krill 20mm',
      notes: 'Ricattura notturna ore 02:40 sotto luce LED morbida',
      weather: {
        lat: 45.4642,
        lon: 10.6194,
        date: new Date().toISOString().slice(0, 10),
        time: '02:40',
        tempC: 11.2,
        pressureHpa: 1007,
        pressureTrend: 'in calo',
        pressureArrow: '↓',
        windKmh: 16,
        gustsKmh: 27,
        windDeg: 225,
        windCode: 'SO',
        windName: 'Libeccio (SO)',
        windArrow: '↗',
        condition: 'Pioggia debole',
        windyUrl: 'https://www.windy.com/45.4642/10.6194?wind,45.4642,10.6194,12',
        source: 'Open-Meteo Live (ECMWF)',
      },
    },
  });
}

// ==================== BOOTSTRAP ====================
function init() {
  cropper = new FlankCropper($('cropper-canvas'));

  // Ensure any stale orientation lock is released on startup
  try {
    screen.orientation?.unlock?.();
  } catch {
    // ignore
  }
  updateFlipCamLabel();

  // Re-adapt live camera stream & cropper smoothly when phone rotates
  let orientTimer = null;
  const handleOrientationChange = () => {
    clearTimeout(orientTimer);
    orientTimer = setTimeout(() => {
      if (state.cameraActive && !state.capturing) {
        startCamera({ silent: true });
      }
      if (cropper && state.currentImageEl) {
        cropper.render();
      }
    }, 280);
  };
  if (screen.orientation?.addEventListener) {
    screen.orientation.addEventListener('change', handleOrientationChange);
  } else {
    window.addEventListener('orientationchange', handleOrientationChange);
  }

  // Bottom navigation
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Topbar toggles
  $('btn-rotate-app')?.addEventListener('click', toggleScreenOrientation);
  $('btn-voice-toggle').addEventListener('click', toggleVoice);
  $('btn-night-vision').addEventListener('click', toggleNightVision);

  // Camera buttons
  $('btn-start-camera').addEventListener('click', () => startCamera());
  $('btn-flip-camera').addEventListener('click', flipCamera);
  $('btn-soft-light').addEventListener('click', toggleSoftLight);
  $('btn-shutter').addEventListener('click', triggerSmartBurst);

  $('btn-timer-toggle').addEventListener('click', () => {
    if (state.timerRunning) stopCarpCareTimer();
    else startCarpCareTimer();
  });

  // Trigger mode pills
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.triggerMode = btn.dataset.mode;
      state.stableSince = 0;
      $('stability-lock-badge').classList.add('hidden');

      if (state.cameraActive) {
        await ensureWhistleTrigger(state.triggerMode === 'whistle');
      }
      const labels = {
        auto: 'Auto-Stabilità: 6s di margine, poi raffica automatica appena resti fermo',
        whistle: 'Fischio Offline: fischia forte per avviare la raffica prolungata',
        timer: `Timer ${state.prepSeconds}s: premi Scatta, hai ${state.prepSeconds}s per posizionarti con la carpa`,
      };
      showToast(labels[state.triggerMode]);
    });
  });

  // Preparation timer selector (10s / 15s / 20s)
  document.querySelectorAll('#seg-prep-sec .mini-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#seg-prep-sec .mini-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.prepSeconds = Number(btn.dataset.sec) || 10;
      showToast(`Attesa impostata a ${state.prepSeconds} secondi`);
    });
  });

  // Prolonged burst selector (3s·6 / 5s·10 / 7s·14)
  document.querySelectorAll('#seg-burst-cfg .mini-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#seg-burst-cfg .mini-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.burstCount = Number(btn.dataset.count) || 10;
      state.burstIntervalMs = Number(btn.dataset.ms) || 500;
      const sec = Math.round((state.burstCount * state.burstIntervalMs) / 1000);
      showToast(`Raffica anti-codata: ${state.burstCount} scatti in ${sec} secondi`);
    });
  });

  // Weather manual refresh button (uses EXIF GPS or live smartphone GPS)
  $('btn-fetch-weather')?.addEventListener('click', () => {
    refreshWeatherForCurrentCatch({ silent: false });
  });

  // Burst drawer actions
  $('btn-close-burst').addEventListener('click', () => $('burst-panel').classList.add('hidden'));
  $('btn-download-winner').addEventListener('click', () => {
    const f = state.burstFrames[state.selectedBurstIdx];
    if (f) {
      downloadDataUrl(f.dataUrl, `ScaleShot_Cattura_${Date.now()}.jpg`);
      showToast('Foto ricordo scaricata in galleria!');
    }
  });
  $('btn-send-scaleid').addEventListener('click', () => {
    const f = state.burstFrames[state.selectedBurstIdx];
    if (f) {
      $('burst-panel').classList.add('hidden');
      stopCarpCareTimer();
      loadPhotoIntoScaleId(f.dataUrl, {
        weather: state.lastBurstWeather,
        prefill: {
          time: state.lastBurstTime || '',
        },
      });
    }
  });

  // File upload inputs (Gallery, Google Photos, or Native Camera fallback) + EXIF Date/GPS extraction
  const handleFileUpload = async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    ev.target.value = '';
    showToast('Lettura foto e metadati EXIF (data/GPS)…');
    try {
      const [exif, dataUrl] = await Promise.all([readImageExif(file), fileToDataUrl(file)]);
      await loadPhotoIntoScaleId(dataUrl, { exif });
      if (exif.lat && exif.lon) {
        showToast(`Foto caricata! Trovati EXIF (${exif.date || 'data'} + GPS) — scarico meteo.`);
      } else {
        showToast('Foto caricata! Regola il riquadro verde sulle squame.');
      }
    } catch {
      showToast('Impossibile leggere questa immagine, riprova con un JPG/PNG');
    }
  };
  [
    'input-camera-upload',
    'input-native-camera',
    'input-quick-upload',
    'input-scaleid-upload',
    'input-scaleid-empty',
    'input-archive-upload',
  ].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('change', handleFileUpload);
  });

  // ScaleID controls
  document.querySelectorAll('#seg-flank .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#seg-flank .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.currentFlank = btn.dataset.val;
    });
  });

  $('btn-flip-head').addEventListener('click', () => {
    state.flipHeadRight = !state.flipHeadRight;
    $('btn-flip-head').textContent = state.flipHeadRight ? 'Testa: DX ⇄' : 'Testa: SX ⇄';
    showToast(
      state.flipHeadRight
        ? 'Normalizzazione attiva: carpa con testa a destra specchiata per il matching'
        : 'Normalizzazione standard: testa a sinistra'
    );
  });

  $('btn-rotate-photo')?.addEventListener('click', rotateCurrentPhoto90);

  $('btn-run-scaleid').addEventListener('click', runScaleIdAnalysis);
  $('btn-load-demo').addEventListener('click', handleLoadDemoArchive);
  $('btn-test-recapture').addEventListener('click', handleTestNightRecapture);

  // Toggle keypoint match lines on/off for clean visual comparison
  $('btn-lines-toggle')?.addEventListener('click', () => {
    state.showMatchLines = !state.showMatchLines;
    $('btn-lines-toggle').textContent = state.showMatchLines ? 'Nascondi Linee' : 'Mostra Linee';
    if (state.blinkMode) {
      state.blinkMode = false;
      $('verify-canvas').classList.remove('hidden');
      $('blink-container').classList.add('hidden');
      $('btn-blink-toggle').textContent = 'Confronto Rapido';
    }
    renderScaleIdMatches();
  });

  // Visual blink/opacity comparator
  $('btn-blink-toggle').addEventListener('click', () => {
    state.blinkMode = !state.blinkMode;
    $('verify-canvas').classList.toggle('hidden', state.blinkMode);
    $('blink-container').classList.toggle('hidden', !state.blinkMode);
    $('btn-blink-toggle').textContent = state.blinkMode ? 'Torna affiancate' : 'Confronto Rapido';
  });

  $('blink-range').addEventListener('input', (e) => {
    $('blink-img-b').style.opacity = String(Number(e.target.value) / 100);
  });

  // Quick 1-tap weight estimate chips (when fish wasn't weighed)
  document.querySelectorAll('#size-chips .size-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const already = chip.classList.contains('active');
      document.querySelectorAll('#size-chips .size-chip').forEach((c) => c.classList.remove('active'));
      if (already) {
        state.selectedEstimateKg = null;
        showToast('Ripristinata stima automatica');
      } else {
        chip.classList.add('active');
        state.selectedEstimateKg = parseFloat(chip.dataset.kg);
        $('field-weight').value = '';
        showToast(`Stima impostata a ~${state.selectedEstimateKg.toFixed(1)} kg`);
      }
    });
  });

  $('field-weight')?.addEventListener('input', () => {
    if ($('field-weight').value.trim()) {
      state.selectedEstimateKg = null;
      document.querySelectorAll('#size-chips .size-chip').forEach((c) => c.classList.remove('active'));
    }
  });

  // Save Catch Form
  $('save-catch-form').addEventListener('submit', handleSaveCatchSubmit);
  $('btn-unlink-carp').addEventListener('click', setSaveModeNew);
  $('btn-download-current-trophy').addEventListener('click', () => {
    if (state.currentTrophyDataUrl) {
      downloadDataUrl(state.currentTrophyDataUrl, `ScaleShot_Ricordo_${Date.now()}.jpg`);
      showToast('Foto ricordo intera scaricata!');
    }
  });

  // Archive controls
  $('btn-archive-load-demo').addEventListener('click', handleLoadDemoArchive);
  $('btn-goto-camera').addEventListener('click', () => switchTab('camera'));
  $('btn-close-modal').addEventListener('click', closeCarpModal);
  $('modal-backdrop').addEventListener('click', closeCarpModal);

  $('archive-filters-bar')?.addEventListener('click', (ev) => {
    const chip = ev.target.closest('.filter-chip');
    if (!chip) return;
    const row = chip.closest('.filter-chip-row[data-filter-group]');
    const group = row?.dataset.filterGroup;
    const value = chip.dataset.filterValue;
    if (!group || !value) return;
    state.archiveFilters[group] = value;
    renderArchiveView();
  });

  $('archive-sort')?.addEventListener('change', (ev) => {
    state.archiveFilters.sort = ev.target.value || 'recent';
    renderArchiveView();
  });

  $('btn-reset-filters')?.addEventListener('click', () => resetArchiveFilters());
  $('btn-empty-reset-filters')?.addEventListener('click', () => resetArchiveFilters());

  $('btn-export-backup').addEventListener('click', async () => {
    const json = await exportArchiveJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    downloadDataUrl(url, `ScaleShot_Backup_${new Date().toISOString().slice(0, 10)}.json`);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('Backup JSON esportato!');
  });

  $('input-import-backup').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    ev.target.value = '';
    try {
      const text = await file.text();
      const count = await importArchiveJson(text);
      await refreshArchiveUI();
      showToast(`Importati ${count} esemplari dal backup!`);
    } catch {
      showToast('File backup JSON non valido');
    }
  });

  // Register offline Service Worker when served via HTTP/HTTPS
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  refreshArchiveUI();
}

init();
