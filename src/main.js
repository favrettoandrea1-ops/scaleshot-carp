import './styles.css';
import { CameraAnalyzer, captureSmartBurst } from './engine/cameraEngine.js';
import { AcousticTrigger, VoiceDirector } from './engine/voiceDirector.js';
import {
  compareScaleSignatures,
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

// ==================== APP STATE ====================
const state = {
  activeTab: 'camera',
  nightVision: false,
  voiceEnabled: true,

  // Camera state
  cameraActive: false,
  facingMode: 'user', // default front-cam for solo self-take with visual alignment, switchable to rear
  triggerMode: 'auto', // 'auto' | 'whistle' | 'timer'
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

  // ScaleID state
  currentTrophyDataUrl: null,
  currentImageEl: null,
  currentFlank: 'left',
  flipHeadRight: false,
  currentSignature: null,
  lastMatches: [],
  selectedMatchIdx: 0,
  blinkMode: false,

  // Archive cache
  carps: [],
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
  if (lbl) lbl.textContent = 'Timer Carp-Care';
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
async function requestResilientCameraStream(facingMode) {
  const attempts = [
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

async function startCamera() {
  stopCamera();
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

    const stage = $('camera-stage');
    stage.classList.remove('is-idle');
    stage.classList.add('is-live');
    $('camera-placeholder').classList.add('hidden');
    $('live-hud-layer').classList.remove('hidden');
    analyzer.reset();
    startCarpCareTimer();

    voice.speak('Fotocamera pronta. Posizionati con la carpa nel riquadro.', { force: true });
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

function stopCamera() {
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
  ensureWhistleTrigger(false);
}

async function flipCamera() {
  state.facingMode = state.facingMode === 'user' ? 'environment' : 'user';
  if (state.cameraActive) {
    await startCamera();
  }
  showToast(state.facingMode === 'user' ? 'Fotocamera frontale (Self-Take)' : 'Fotocamera posteriore');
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
          const isReady = res.framingCode === 'ok' && res.stability >= 84 && res.sharpness >= 22;
          if (isReady) {
            if (!state.stableSince) state.stableSince = Date.now();
            const heldMs = Date.now() - state.stableSince;
            const pct = Math.min(1, heldMs / 750);
            $('stability-lock-badge').classList.remove('hidden');
            $('stability-ring-fg').style.strokeDashoffset = String(ringCircumference * (1 - pct));
            $('stability-lock-text').textContent = pct >= 0.9 ? 'SCATTO' : 'FERMO';

            if (heldMs >= 750) {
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

  if (state.triggerMode === 'timer') {
    for (let s = 5; s >= 1; s--) {
      $('shutter-label').textContent = `${s}s`;
      if (s === 5) voice.speak('5 secondi, mettiti in posa con la carpa', { force: true });
      if (s === 2) voice.speak('Fermo', { force: true });
      await new Promise((r) => setTimeout(r, 1000));
    }
  } else {
    voice.speak('Fermo, scatto!', { force: true });
  }

  $('shutter-label').textContent = '1/5';
  const frames = await captureSmartBurst($('camera-video'), {
    count: 5,
    intervalMs: 170,
    mirror: state.facingMode === 'user',
    onFrame: (idx, total) => {
      $('shutter-label').textContent = `${idx}/${total}`;
      voice.playShutterTone();
    },
  });

  state.burstFrames = frames.slice(0, 3); // Keep Top 3 sharpest
  state.selectedBurstIdx = 0;
  state.capturing = false;
  state.autoCooldownUntil = Date.now() + 7000;
  shutterBtn.classList.remove('capturing');
  $('shutter-label').textContent = 'SCATTA';

  voice.speak('Fatto! 3 scatti nitidi salvati. Rilascia la carpa in acqua!', { force: true });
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

// ==================== SCALEID WORKFLOW ====================
async function loadPhotoIntoScaleId(dataUrl, { roi, flank = 'left', autoAnalyze = false, prefill } = {}) {
  try {
    const img = await loadImage(dataUrl);
    state.currentTrophyDataUrl = dataUrl;
    state.currentImageEl = img;
    state.currentFlank = flank;
    state.flipHeadRight = false;
    state.currentSignature = null;

    // Sync flank buttons
    document.querySelectorAll('#seg-flank .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.val === flank);
    });
    $('btn-flip-head').textContent = 'Testa: SX ⇄';

    $('cropper-empty').classList.add('hidden');
    $('cropper-canvas').classList.remove('hidden');
    $('btn-run-scaleid').disabled = false;
    $('scaleid-results').classList.add('hidden');
    $('save-catch-card').classList.add('hidden');

    cropper.setImage(img, roi);
    switchTab('scaleid');

    // Reset form defaults
    $('field-linked-carp-id').value = '';
    $('field-date').value = prefill?.date || new Date().toISOString().slice(0, 10);
    $('field-weight').value = prefill?.weightKg || '';
    $('field-lake').value = prefill?.lake || '';
    $('field-bait').value = prefill?.bait || '';
    $('field-notes').value = prefill?.notes || '';
    $('field-name').value = prefill?.name || '';
    setSaveModeNew();

    if (autoAnalyze) {
      await runScaleIdAnalysis();
    }
  } catch (err) {
    showToast('Impossibile leggere l immagine selezionata');
  }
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
      // Prioritize same flank signatures, fall back to opposite flank only if empty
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

    // Auto-preselect top candidate if strong match
    if (candidates[0] && candidates[0].score >= 70) {
      linkFormToCarp(candidates[0].carp);
      showToast(`Probabile ricattura: ${candidates[0].carp.name} (${candidates[0].score}%)`);
    } else {
      setSaveModeNew();
    }

    $('scaleid-results').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analizza Squame (ScaleID)';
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

  // Render visual keypoint verification canvas for currently selected candidate
  const sel = state.lastMatches[state.selectedMatchIdx];
  if (sel && state.currentSignature && sel.refSig) {
    $('verify-box').classList.remove('hidden');
    $('verify-title').textContent = `Confronto squame: Nuova vs "${sel.carp.name}" (${sel.score}%)`;
    $('verify-breakdown').textContent = `Keypoint: ${sel.breakdown.keypointScore}% · Struttura: ${sel.breakdown.edgeScore}% · Macro: ${sel.breakdown.macroScore}%`;

    await renderMatchVerificationCanvas(
      $('verify-canvas'),
      state.currentSignature.cropPreviewUrl,
      sel.refSig.cropPreviewUrl,
      sel.inliers
    );

    $('blink-img-a').src = state.currentSignature.cropPreviewUrl;
    $('blink-img-b').src = sel.refSig.cropPreviewUrl;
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
}

function setSaveModeNew() {
  $('field-linked-carp-id').value = '';
  $('field-name').readOnly = false;
  $('field-type').disabled = false;
  const badge = $('save-mode-badge');
  badge.className = 'badge badge-new';
  badge.textContent = 'Nuovo Esemplare';
  $('btn-unlink-carp').classList.add('hidden');
}

async function handleSaveCatchSubmit(e) {
  e.preventDefault();
  if (!state.currentTrophyDataUrl || !state.currentSignature) {
    showToast('Analizza prima le squame con ScaleID');
    return;
  }

  const linkedId = $('field-linked-carp-id').value;
  const weightKg = parseFloat($('field-weight').value);
  const date = $('field-date').value || new Date().toISOString().slice(0, 10);
  const lake = $('field-lake').value.trim();
  const bait = $('field-bait').value.trim();
  const notes = $('field-notes').value.trim();
  const name = $('field-name').value.trim();
  const type = $('field-type').value;

  const captureRecord = {
    id: `cap_${Date.now()}`,
    date,
    weightKg,
    flank: state.currentFlank,
    lake,
    bait,
    notes,
    photoUrl: state.currentTrophyDataUrl, // ALWAYS keeps the FULL trophy keepsake photo (angler + carp)!
    signature: state.currentSignature,
  };

  if (linkedId) {
    await appendCaptureToCarp(linkedId, captureRecord);
    showToast(`Ricattura salvata nello storico di "${name}"!`);
  } else {
    await createCarpFromCapture({ name, type, lake, notes }, captureRecord);
    showToast(`Nuova carpa "${name}" salvata nell'archivio!`);
  }

  await refreshArchiveUI();
  switchTab('archive');
}

// ==================== ARCHIVE & DETAIL MODAL ====================
async function refreshArchiveUI() {
  const carps = await getAllCarps();
  state.carps = carps;

  const totalCarps = carps.length;
  const totalCaptures = carps.reduce((s, c) => s + (c.captures?.length || 0), 0);
  const recaptures = Math.max(0, totalCaptures - totalCarps);
  const pb = carps.reduce((m, c) => Math.max(m, Number(c.maxWeightKg) || 0), 0);

  $('stat-unique').textContent = String(totalCarps);
  $('stat-captures').textContent = String(totalCaptures);
  $('stat-recaptures').textContent = String(recaptures);
  $('stat-pb').textContent = pb > 0 ? `${pb.toFixed(1)} kg` : '-- kg';

  const grid = $('archive-grid');
  grid.innerHTML = '';

  if (totalCarps === 0) {
    $('archive-empty').classList.remove('hidden');
    return;
  }
  $('archive-empty').classList.add('hidden');

  carps.forEach((carp) => {
    const capCount = carp.captures?.length || 0;
    const hasLeft = (carp.signatures?.left?.length || 0) > 0;
    const hasRight = (carp.signatures?.right?.length || 0) > 0;
    const card = document.createElement('article');
    card.className = 'carp-card';
    card.innerHTML = `
      <div class="carp-card-img-wrap">
        <img src="${carp.coverPhotoUrl}" alt="${escapeHtml(carp.name)}" loading="lazy" />
        <span class="carp-weight-tag">${Number(carp.latestWeightKg || 0).toFixed(1)} kg</span>
      </div>
      <div class="carp-card-body">
        <div class="carp-card-top">
          <h3>${escapeHtml(carp.name)}</h3>
          <span class="mono small muted">${capCount} ${capCount === 1 ? 'cattura' : 'catture'}</span>
        </div>
        <div class="carp-card-meta">
          <span>${escapeHtml(carp.type || 'specchi')}</span>
          ${carp.lake ? `<span>· ${escapeHtml(carp.lake)}</span>` : ''}
        </div>
        <div class="flank-chips">
          <span class="flank-chip ${hasLeft ? 'has' : ''}">SX ${hasLeft ? '✓' : '—'}</span>
          <span class="flank-chip ${hasRight ? 'has' : ''}">DX ${hasRight ? '✓' : '—'}</span>
        </div>
      </div>
    `;
    card.addEventListener('click', () => openCarpModal(carp));
    grid.appendChild(card);
  });
}

function openCarpModal(carp) {
  $('modal-carp-name').textContent = carp.name;
  $('modal-carp-meta').textContent = `${carp.type || 'specchi'} · Max ${Number(carp.maxWeightKg || 0).toFixed(
    1
  )} kg · ${carp.captures?.length || 0} catture registrate`;

  const timelineHtml = [...(carp.captures || [])]
    .reverse()
    .map(
      (cap, idx) => `
      <div class="timeline-entry">
        <img src="${cap.photoUrl}" alt="Cattura ${cap.date}" />
        <div>
          <h5><span class="mono">${Number(cap.weightKg || 0).toFixed(1)} kg</span> · ${escapeHtml(cap.date)}</h5>
          <p>Fianco ${cap.flank === 'right' ? 'DX' : 'SX'}${cap.lake ? ` · ${escapeHtml(cap.lake)}` : ''}${
        cap.bait ? ` · ${escapeHtml(cap.bait)}` : ''
      }</p>
          ${cap.notes ? `<p>${escapeHtml(cap.notes)}</p>` : ''}
          <button type="button" class="btn btn-sm btn-secondary btn-dl-cap" data-idx="${idx}">Scarica Foto Ricordo</button>
        </div>
      </div>
    `
    )
    .join('');

  $('modal-body').innerHTML = `
    ${renderGrowthChartSvg(carp.captures)}
    <div>
      <h4 style="margin:0 0 10px;font-size:0.95rem;">Storico Foto Ricordo (Pescatore + Carpa)</h4>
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
      weightKg: 19.1,
      lake: 'Lago Verde — Posta 2 (Notte)',
      bait: 'Squid & Krill 20mm',
      notes: 'Ricattura notturna ore 02:40 sotto luce LED morbida',
    },
  });
}

// ==================== BOOTSTRAP ====================
function init() {
  cropper = new FlankCropper($('cropper-canvas'));

  // Bottom navigation
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Topbar toggles
  $('btn-voice-toggle').addEventListener('click', toggleVoice);
  $('btn-night-vision').addEventListener('click', toggleNightVision);

  // Camera buttons
  $('btn-start-camera').addEventListener('click', startCamera);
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
        auto: 'Auto-Stabilità: scatta da solo appena resti fermo',
        whistle: 'Fischio Offline: fischia forte per avviare la raffica',
        timer: 'Timer 5s: premi Scatta e posizionati davanti alla camera',
      };
      showToast(labels[state.triggerMode]);
    });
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
      loadPhotoIntoScaleId(f.dataUrl);
    }
  });

  // File upload inputs (Gallery, Google Photos, or Native Camera fallback)
  const handleFileUpload = async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    ev.target.value = '';
    showToast('Caricamento foto ricordo in corso…');
    try {
      const dataUrl = await fileToDataUrl(file);
      await loadPhotoIntoScaleId(dataUrl);
      showToast('Foto caricata! Regola il riquadro verde sulle squame.');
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

  $('btn-run-scaleid').addEventListener('click', runScaleIdAnalysis);
  $('btn-load-demo').addEventListener('click', handleLoadDemoArchive);
  $('btn-test-recapture').addEventListener('click', handleTestNightRecapture);

  // Visual blink/opacity comparator
  $('btn-blink-toggle').addEventListener('click', () => {
    state.blinkMode = !state.blinkMode;
    $('verify-canvas').classList.toggle('hidden', state.blinkMode);
    $('blink-container').classList.toggle('hidden', !state.blinkMode);
    $('btn-blink-toggle').textContent = state.blinkMode ? 'Mostra Linee Keypoint' : 'Confronto Rapido';
  });

  $('blink-range').addEventListener('input', (e) => {
    $('blink-img-b').style.opacity = String(Number(e.target.value) / 100);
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
