/**
 * SoloShot Carp-Care — Real-time Vision & Smart Burst Engine (100% Offline)
 *
 * Computes:
 *  - Discrete 2D Laplacian variance (real optical sharpness / anti-blur)
 *  - Frame-to-frame motion delta (subject stability lock)
 *  - Foreground edge distribution (framing guidance: left/right/border clip)
 *  - Exposure balance (day & night headlight glare protection)
 */

const ANALYSIS_W = 240;
const ANALYSIS_H = 135;

export class CameraAnalyzer {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = ANALYSIS_W;
    this.canvas.height = ANALYSIS_H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.prevGray = null;
    this.baselineSharpness = 18;
  }

  reset() {
    this.prevGray = null;
  }

  /**
   * Analyze the current HTMLVideoElement or HTMLImageElement frame.
   * Returns stability (0..100), sharpness (raw + normalized 0..100),
   * framing hint ('ok' | 'move_left' | 'move_right' | 'too_close' | 'too_dark' | 'overexposed'),
   * and exposure stats.
   */
  analyzeSource(source) {
    if (!source) return null;
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    if (!sw || !sh) return null;

    this.ctx.drawImage(source, 0, 0, ANALYSIS_W, ANALYSIS_H);
    const { data } = this.ctx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H);
    const gray = new Float32Array(ANALYSIS_W * ANALYSIS_H);

    let lumSum = 0;
    let darkPixels = 0;
    let brightPixels = 0;

    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      gray[p] = y;
      lumSum += y;
      if (y < 24) darkPixels++;
      if (y > 242) brightPixels++;
    }

    const totalPixels = ANALYSIS_W * ANALYSIS_H;
    const meanLum = lumSum / totalPixels;
    const darkRatio = darkPixels / totalPixels;
    const brightRatio = brightPixels / totalPixels;

    // 1. Stability (inverse of normalized frame delta in center ROI)
    let stability = 100;
    if (this.prevGray) {
      let diffSum = 0;
      let count = 0;
      const x0 = Math.floor(ANALYSIS_W * 0.12);
      const x1 = Math.floor(ANALYSIS_W * 0.88);
      const y0 = Math.floor(ANALYSIS_H * 0.15);
      const y1 = Math.floor(ANALYSIS_H * 0.88);
      for (let y = y0; y < y1; y += 2) {
        const row = y * ANALYSIS_W;
        for (let x = x0; x < x1; x += 2) {
          diffSum += Math.abs(gray[row + x] - this.prevGray[row + x]);
          count++;
        }
      }
      const meanDiff = diffSum / Math.max(1, count);
      // meanDiff ~ 0..2 = rock steady, >= 14 = strong motion
      stability = Math.max(0, Math.min(100, Math.round(100 - (meanDiff - 1.1) * 8.5)));
    }
    this.prevGray = gray;

    // 2. Sharpness via 2D Discrete Laplacian variance + edge balance across horizontal zones
    const x0 = Math.floor(ANALYSIS_W * 0.08);
    const x1 = Math.floor(ANALYSIS_W * 0.92);
    const y0 = Math.floor(ANALYSIS_H * 0.16);
    const y1 = Math.floor(ANALYSIS_H * 0.88);

    let lapSum = 0;
    let lapSqSum = 0;
    let lapCount = 0;

    let leftEdge = 0;
    let centerEdge = 0;
    let rightEdge = 0;
    let borderEdge = 0;
    let topEdgeClip = 0;
    let anglerHeadZoneEdge = 0;
    let weightedX = 0;
    let totalEdgeWeight = 0;

    for (let y = Math.floor(ANALYSIS_H * 0.04); y < y1; y++) {
      const row = y * ANALYSIS_W;
      const ry = y / ANALYSIS_H;
      for (let x = x0; x < x1; x++) {
        const idx = row + x;
        const lap =
          4 * gray[idx] -
          gray[idx - 1] -
          gray[idx + 1] -
          gray[idx - ANALYSIS_W] -
          gray[idx + ANALYSIS_W];
        const absLap = Math.abs(lap);

        // Track angler face/headroom zone (top-center band)
        const rx = x / ANALYSIS_W;
        if (ry < 0.08 && rx > 0.3 && rx < 0.7 && absLap > 14) {
          topEdgeClip += absLap;
        }
        if (ry >= 0.08 && ry <= 0.34 && rx > 0.3 && rx < 0.7 && absLap > 12) {
          anglerHeadZoneEdge += absLap;
        }

        // Carp + angler body sharpness zone
        if (y >= y0) {
          lapSum += lap;
          lapSqSum += lap * lap;
          lapCount++;

          if (absLap > 12) {
            weightedX += x * absLap;
            totalEdgeWeight += absLap;
            if (rx < 0.12 || rx > 0.88) borderEdge += absLap;
            if (rx < 0.35) leftEdge += absLap;
            else if (rx > 0.65) rightEdge += absLap;
            else centerEdge += absLap;
          }
        }
      }
    }

    const lapMean = lapSum / Math.max(1, lapCount);
    const lapVariance = Math.max(0, lapSqSum / Math.max(1, lapCount) - lapMean * lapMean);
    // Smooth adaptive calibration for sharpness score (0..100)
    const sharpnessNorm = Math.max(0, Math.min(100, Math.round((Math.log1p(lapVariance) / Math.log1p(650)) * 100)));

    // 3. Trophy Shot Framing (Angler Headroom + Full Carp Clearance) & Exposure hint
    const centerOfMassX = totalEdgeWeight > 1 ? weightedX / totalEdgeWeight / ANALYSIS_W : 0.5;
    const borderRatio = borderEdge / Math.max(1, totalEdgeWeight);
    const headClipRatio = topEdgeClip / Math.max(1, anglerHeadZoneEdge + topEdgeClip);

    let framingCode = 'ok';
    let framingLabel = 'Tu e la carpa centrati — pronto allo scatto';
    let voiceCue = '';

    if (meanLum < 26 && darkRatio > 0.72) {
      framingCode = 'too_dark';
      framingLabel = 'Troppo buio — accendi luce morbida';
      voiceCue = 'Troppo buio, accendi la luce morbida';
    } else if (brightRatio > 0.28 || meanLum > 222) {
      framingCode = 'overexposed';
      framingLabel = 'Luce troppo forte sulle squame';
      voiceCue = 'Luce troppo forte, attenua la lampada';
    } else if (headClipRatio > 0.42 && topEdgeClip > 220) {
      framingCode = 'head_clip';
      framingLabel = 'Testa vicina al bordo alto — arretra o inclina su';
      voiceCue = 'Testa vicina al bordo alto, abbassati leggermente o arretra';
    } else if (borderRatio > 0.29 && centerEdge < (leftEdge + rightEdge) * 0.65) {
      framingCode = 'too_close';
      framingLabel = 'Coda o muso vicini ai bordi — arretra leggermente';
      voiceCue = 'Attenzione ai bordi, arretra leggermente';
    } else if (centerOfMassX < 0.37) {
      framingCode = 'move_right';
      framingLabel = 'Spostati leggermente a destra';
      voiceCue = 'Spostati leggermente a destra';
    } else if (centerOfMassX > 0.63) {
      framingCode = 'move_left';
      framingLabel = 'Spostati leggermente a sinistra';
      voiceCue = 'Spostati leggermente a sinistra';
    }

    return {
      stability,
      sharpnessRaw: lapVariance,
      sharpness: sharpnessNorm,
      meanLum: Math.round(meanLum),
      centerOfMassX,
      framingCode,
      framingLabel,
      voiceCue,
    };
  }
}

/**
 * Scores a captured full-resolution canvas frame for Smart Burst Auto-Pick.
 * Evaluates true sharpness (Laplacian variance on ROI), exposure quality, and contrast.
 */
export function scoreCapturedCanvas(fullCanvas) {
  const probe = document.createElement('canvas');
  const pw = 480;
  const ph = Math.max(180, Math.round((fullCanvas.height / fullCanvas.width) * pw));
  probe.width = pw;
  probe.height = ph;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(fullCanvas, 0, 0, pw, ph);

  const { data } = ctx.getImageData(0, 0, pw, ph);
  const gray = new Float32Array(pw * ph);

  let lumSum = 0;
  let clipped = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    gray[p] = y;
    lumSum += y;
    if (y < 12 || y > 246) clipped++;
  }
  const meanLum = lumSum / (pw * ph);
  const clippedRatio = clipped / (pw * ph);

  // Laplacian variance on center 76% x 72% (where carp & scales sit)
  const x0 = Math.floor(pw * 0.12);
  const x1 = Math.floor(pw * 0.88);
  const y0 = Math.floor(ph * 0.14);
  const y1 = Math.floor(ph * 0.86);

  let sum = 0;
  let sqSum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * pw;
    for (let x = x0; x < x1; x++) {
      const idx = row + x;
      const lap =
        4 * gray[idx] -
        gray[idx - 1] -
        gray[idx + 1] -
        gray[idx - pw] -
        gray[idx + pw];
      sum += lap;
      sqSum += lap * lap;
      count++;
    }
  }
  const mean = sum / Math.max(1, count);
  const variance = Math.max(0, sqSum / Math.max(1, count) - mean * mean);

  const sharpnessScore = Math.max(0, Math.min(100, Math.round((Math.log1p(variance) / Math.log1p(800)) * 100)));
  const lumPenalty = Math.abs(meanLum - 122) / 122;
  const exposureScore = Math.max(0, Math.min(100, Math.round((1 - lumPenalty * 0.65 - clippedRatio * 0.9) * 100)));
  const totalScore = Math.round(sharpnessScore * 0.72 + exposureScore * 0.28);

  return {
    sharpnessRaw: variance,
    sharpnessScore,
    exposureScore,
    totalScore,
  };
}

/**
 * Captures a high-res burst of N frames from a live video stream,
 * scores every frame, and returns the sorted results (best first).
 */
export async function captureSmartBurst(videoEl, { count = 5, intervalMs = 170, mirror = false, onFrame } = {}) {
  const vw = videoEl.videoWidth || 1280;
  const vh = videoEl.videoHeight || 720;
  const frames = [];

  for (let i = 0; i < count; i++) {
    const c = document.createElement('canvas');
    c.width = vw;
    c.height = vh;
    const ctx = c.getContext('2d');
    if (mirror) {
      ctx.translate(vw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(videoEl, 0, 0, vw, vh);
    const metrics = scoreCapturedCanvas(c);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    frames.push({
      id: `burst_${Date.now()}_${i}`,
      index: i + 1,
      dataUrl,
      width: vw,
      height: vh,
      ...metrics,
    });
    if (onFrame) onFrame(i + 1, count);
    if (i < count - 1) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  frames.sort((a, b) => b.totalScore - a.totalScore);
  return frames;
}
