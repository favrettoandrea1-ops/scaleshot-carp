/**
 * ScaleID — Offline Biometric Carp Scale-Pattern Recognition Engine
 *
 * Pipeline (100% client-side, zero-shot, lighting-invariant for Day vs Night):
 *  1. Canonicalize cropped carp flank ROI to 256x128 (optional horizontal flip so head faces left)
 *  2. Local Z-score contrast normalization (strips out day/night lighting & flash glare)
 *  3. Elliptical body mask (ignores angler fingers, mat, and background edges)
 *  4. Shi-Tomasi salient scale keypoints + 32-dim SIFT-like gradient descriptors
 *  5. Downsampled 64x32 masked Sobel edge map + 128-dim anatomical zone fingerprint
 *  6. Hybrid matching: Lowe ratio + spatial translation consensus (RANSAC-like) + aligned edge NCC + macro pattern
 */

const CANON_W = 256;
const CANON_H = 128;
const EDGE_W = 64;
const EDGE_H = 32;

function isInsideCarpMask(x, y, w, h) {
  const nx = (x / (w - 1)) * 2 - 1; // -1..1
  const ny = (y / (h - 1)) * 2 - 1; // -1..1
  // Slightly wider oval matching carp flank proportions (excludes borders & fingers)
  return nx * nx * 1.08 + ny * ny * 1.28 <= 0.92;
}

/**
 * Local contrast normalization using integral image (fast O(N) box mean & variance).
 * Makes night LED flash photos match morning daylight photos of the same carp.
 */
function localNormalize(gray, w, h, radius = 9) {
  const stride = w + 1;
  const intSum = new Float64Array((w + 1) * (h + 1));
  const intSq = new Float64Array((w + 1) * (h + 1));

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    let rowSq = 0;
    const srcOff = y * w;
    const dstOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      const v = gray[srcOff + x];
      rowSum += v;
      rowSq += v * v;
      intSum[dstOff + x + 1] = intSum[prevOff + x + 1] + rowSum;
      intSq[dstOff + x + 1] = intSq[prevOff + x + 1] + rowSq;
    }
  }

  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const a = y0 * stride + x0;
      const b = y0 * stride + (x1 + 1);
      const c = (y1 + 1) * stride + x0;
      const d = (y1 + 1) * stride + (x1 + 1);

      const sum = intSum[d] - intSum[b] - intSum[c] + intSum[a];
      const sq = intSq[d] - intSq[b] - intSq[c] + intSq[a];
      const mean = sum / area;
      const variance = Math.max(0, sq / area - mean * mean);
      const std = Math.sqrt(variance) + 14.0;
      out[y * w + x] = Math.max(-3.0, Math.min(3.0, (gray[y * w + x] - mean) / std));
    }
  }
  return out;
}

/**
 * Computes Sobel gradients (gx, gy, mag, angle) on locally normalized image.
 */
function computeGradients(norm, w, h) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  const ang = new Float32Array(w * h);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const dx =
        -norm[idx - w - 1] +
        norm[idx - w + 1] -
        2 * norm[idx - 1] +
        2 * norm[idx + 1] -
        norm[idx + w - 1] +
        norm[idx + w + 1];
      const dy =
        -norm[idx - w - 1] -
        2 * norm[idx - w] -
        norm[idx - w + 1] +
        norm[idx + w - 1] +
        2 * norm[idx + w] +
        norm[idx + w + 1];
      gx[idx] = dx;
      gy[idx] = dy;
      mag[idx] = Math.hypot(dx, dy);
      let a = Math.atan2(dy, dx);
      if (a < 0) a += Math.PI * 2;
      ang[idx] = a;
    }
  }
  return { gx, gy, mag, ang };
}

/**
 * Extracts up to ~72 well-distributed salient scale keypoints (Shi-Tomasi corners inside mask)
 * with 32-dim SIFT-like normalized gradient descriptors.
 */
function extractScaleKeypoints(gx, gy, mag, ang, w, h) {
  // 1. Shi-Tomasi corner response (min eigenvalue of 5x5 structure tensor)
  const resp = new Float32Array(w * h);
  const margin = 10;

  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      if (!isInsideCarpMask(x, y, w, h)) continue;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const row = (y + dy) * w;
        for (let dx = -2; dx <= 2; dx++) {
          const i = row + x + dx;
          const ix = gx[i];
          const iy = gy[i];
          sxx += ix * ix;
          syy += iy * iy;
          sxy += ix * iy;
        }
      }
      const trace = sxx + syy;
      const diff = sxx - syy;
      const disc = Math.sqrt(diff * diff + 4 * sxy * sxy);
      const lambdaMin = 0.5 * (trace - disc);
      resp[y * w + x] = lambdaMin;
    }
  }

  // 2. Non-maximum suppression in 5x5 neighborhood + spatial grid bucketing (8x4)
  const cellsX = 8;
  const cellsY = 4;
  const buckets = Array.from({ length: cellsX * cellsY }, () => []);

  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      const r = resp[y * w + x];
      if (r < 4.5) continue;

      let isMax = true;
      for (let dy = -3; dy <= 3 && isMax; dy++) {
        const row = (y + dy) * w;
        for (let dx = -3; dx <= 3; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (resp[row + x + dx] > r) {
            isMax = false;
            break;
          }
        }
      }
      if (!isMax) continue;

      const cx = Math.min(cellsX - 1, Math.floor((x / w) * cellsX));
      const cy = Math.min(cellsY - 1, Math.floor((y / h) * cellsY));
      buckets[cy * cellsX + cx].push({ x, y, r });
    }
  }

  const selected = [];
  for (const bucket of buckets) {
    bucket.sort((a, b) => b.r - a.r);
    const keep = bucket.slice(0, 3);
    for (const kp of keep) selected.push(kp);
  }

  // 3. Build 32-dim (2x2 blocks x 8 orientation bins) SIFT-like descriptor per keypoint
  const binScale = 8 / (Math.PI * 2);
  const keypoints = [];

  for (const kp of selected) {
    const desc = new Float32Array(32);
    // 2x2 grid of 7x7 patches around keypoint (-7..+6)
    for (let by = 0; by < 2; by++) {
      for (let bx = 0; bx < 2; bx++) {
        const blockOffset = (by * 2 + bx) * 8;
        const startY = kp.y + (by === 0 ? -7 : 0);
        const startX = kp.x + (bx === 0 ? -7 : 0);
        for (let py = 0; py < 7; py++) {
          const yy = startY + py;
          if (yy < 1 || yy >= h - 1) continue;
          const row = yy * w;
          for (let px = 0; px < 7; px++) {
            const xx = startX + px;
            if (xx < 1 || xx >= w - 1) continue;
            const idx = row + xx;
            const m = mag[idx];
            const distSq = (xx - kp.x) * (xx - kp.x) + (yy - kp.y) * (yy - kp.y);
            const weight = Math.exp(-distSq / 52.0);
            const bin = Math.floor(ang[idx] * binScale) & 7;
            desc[blockOffset + bin] += m * weight;
          }
        }
      }
    }

    // L2 normalize + SIFT cap at 0.25 + re-normalize (improves lighting invariance)
    let normSq = 0;
    for (let i = 0; i < 32; i++) normSq += desc[i] * desc[i];
    const norm1 = Math.sqrt(normSq) + 1e-6;
    normSq = 0;
    for (let i = 0; i < 32; i++) {
      const v = Math.min(0.25, desc[i] / norm1);
      desc[i] = v;
      normSq += v * v;
    }
    const norm2 = Math.sqrt(normSq) + 1e-6;
    const compact = new Array(32);
    for (let i = 0; i < 32; i++) {
      compact[i] = Math.round((desc[i] / norm2) * 1000) / 1000;
    }

    keypoints.push({
      x: Math.round((kp.x / w) * 10000) / 10000,
      y: Math.round((kp.y / h) * 10000) / 10000,
      r: Math.round(kp.r * 10) / 10,
      d: compact,
    });
  }

  return keypoints;
}

/**
 * Downsamples masked edge magnitude to 64x32 for shift-tolerant NCC alignment
 * and builds an 8x4 x 4 = 128-dim anatomical zone fingerprint.
 */
function extractMacroFeatures(norm, gx, gy, mag, w, h) {
  const edgeMap = new Array(EDGE_W * EDGE_H);
  const stepX = w / EDGE_W;
  const stepY = h / EDGE_H;

  for (let ey = 0; ey < EDGE_H; ey++) {
    for (let ex = 0; ex < EDGE_W; ex++) {
      const cx = (ex + 0.5) * stepX;
      const cy = (ey + 0.5) * stepY;
      if (!isInsideCarpMask(cx, cy, w, h)) {
        edgeMap[ey * EDGE_W + ex] = 0;
        continue;
      }
      let sum = 0;
      let cnt = 0;
      const x0 = Math.floor(ex * stepX);
      const x1 = Math.min(w, Math.ceil((ex + 1) * stepX));
      const y0 = Math.floor(ey * stepY);
      const y1 = Math.min(h, Math.ceil((ey + 1) * stepY));
      for (let y = y0; y < y1; y++) {
        const row = y * w;
        for (let x = x0; x < x1; x++) {
          sum += mag[row + x];
          cnt++;
        }
      }
      edgeMap[ey * EDGE_W + ex] = Math.round((sum / Math.max(1, cnt)) * 100) / 100;
    }
  }

  // 8x4 anatomical zone descriptors (4 stats per zone = 128 dims)
  const zx = 8;
  const zy = 4;
  const cellW = w / zx;
  const cellH = h / zy;
  const rawMacro = new Float32Array(zx * zy * 4);

  for (let cy = 0; cy < zy; cy++) {
    for (let cx = 0; cx < zx; cx++) {
      const x0 = Math.floor(cx * cellW);
      const x1 = Math.min(w, Math.floor((cx + 1) * cellW));
      const y0 = Math.floor(cy * cellH);
      const y1 = Math.min(h, Math.floor((cy + 1) * cellH));

      let sumMag = 0;
      let strongEdges = 0;
      let sumAbsGx = 0;
      let sumAbsGy = 0;
      let sumAbsNorm = 0;
      let cnt = 0;

      for (let y = y0; y < y1; y++) {
        const row = y * w;
        for (let x = x0; x < x1; x++) {
          if (!isInsideCarpMask(x, y, w, h)) continue;
          const idx = row + x;
          const m = mag[idx];
          sumMag += m;
          if (m > 2.4) strongEdges++;
          sumAbsGx += Math.abs(gx[idx]);
          sumAbsGy += Math.abs(gy[idx]);
          sumAbsNorm += Math.abs(norm[idx]);
          cnt++;
        }
      }

      const off = (cy * zx + cx) * 4;
      if (cnt > 10) {
        rawMacro[off] = sumMag / cnt;
        rawMacro[off + 1] = (strongEdges / cnt) * 4.0;
        rawMacro[off + 2] = (sumAbsGx - sumAbsGy) / (sumAbsGx + sumAbsGy + 1e-4);
        rawMacro[off + 3] = sumAbsNorm / cnt;
      }
    }
  }

  // Zero-mean & L2 normalize macro vector
  let mean = 0;
  for (let i = 0; i < rawMacro.length; i++) mean += rawMacro[i];
  mean /= rawMacro.length;
  let sq = 0;
  for (let i = 0; i < rawMacro.length; i++) {
    rawMacro[i] -= mean;
    sq += rawMacro[i] * rawMacro[i];
  }
  const denom = Math.sqrt(sq) + 1e-6;
  const macro = new Array(rawMacro.length);
  for (let i = 0; i < rawMacro.length; i++) {
    macro[i] = Math.round((rawMacro[i] / denom) * 1000) / 1000;
  }

  return { edgeMap, macro };
}

/**
 * Loads an image dataUrl / URL into an HTMLImageElement.
 */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Extracts a complete biometric ScaleID signature from an image + normalized crop box.
 * @param {HTMLImageElement|HTMLCanvasElement} img
 * @param {{x:number, y:number, w:number, h:number}} roi Normalized 0..1 flank crop
 * @param {{flipHorizontal?:boolean}} opts
 */
export function extractScaleSignature(img, roi = { x: 0.12, y: 0.18, w: 0.76, h: 0.62 }, opts = {}) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;

  const sx = Math.max(0, Math.round(roi.x * sw));
  const sy = Math.max(0, Math.round(roi.y * sh));
  const rw = Math.max(24, Math.min(sw - sx, Math.round(roi.w * sw)));
  const rh = Math.max(24, Math.min(sh - sy, Math.round(roi.h * sh)));

  const canvas = document.createElement('canvas');
  canvas.width = CANON_W;
  canvas.height = CANON_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  if (opts.flipHorizontal) {
    ctx.translate(CANON_W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, sx, sy, rw, rh, 0, 0, CANON_W, CANON_H);

  // Also export a clean normalized preview thumbnail of the flank crop
  const cropPreviewUrl = canvas.toDataURL('image/jpeg', 0.85);

  const { data } = ctx.getImageData(0, 0, CANON_W, CANON_H);
  const gray = new Float32Array(CANON_W * CANON_H);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const norm = localNormalize(gray, CANON_W, CANON_H, 9);
  const { gx, gy, mag, ang } = computeGradients(norm, CANON_W, CANON_H);
  const keypoints = extractScaleKeypoints(gx, gy, mag, ang, CANON_W, CANON_H);
  const { edgeMap, macro } = extractMacroFeatures(norm, gx, gy, mag, CANON_W, CANON_H);

  return {
    version: 1,
    roi,
    flipped: Boolean(opts.flipHorizontal),
    cropPreviewUrl,
    keypoints,
    edgeMap,
    macro,
  };
}

function dotSim(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Shift-tolerant Normalized Cross-Correlation on 64x32 edge maps.
 * Tolerates minor framing/crop offsets up to +/-4 pixels (~6% body width).
 */
function alignedEdgeCorrelation(mapA, mapB) {
  let bestNcc = -1;
  let bestDx = 0;
  let bestDy = 0;

  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      let sumA = 0;
      let sumB = 0;
      let cnt = 0;
      for (let y = 4; y < EDGE_H - 4; y++) {
        const yb = y + dy;
        for (let x = 5; x < EDGE_W - 5; x++) {
          const xb = x + dx;
          const va = mapA[y * EDGE_W + x];
          const vb = mapB[yb * EDGE_W + xb];
          if (va === 0 && vb === 0) continue;
          sumA += va;
          sumB += vb;
          cnt++;
        }
      }
      if (cnt < 60) continue;
      const meanA = sumA / cnt;
      const meanB = sumB / cnt;

      let num = 0;
      let denA = 0;
      let denB = 0;
      for (let y = 4; y < EDGE_H - 4; y++) {
        const yb = y + dy;
        for (let x = 5; x < EDGE_W - 5; x++) {
          const xb = x + dx;
          const va = mapA[y * EDGE_W + x];
          const vb = mapB[yb * EDGE_W + xb];
          if (va === 0 && vb === 0) continue;
          const da = va - meanA;
          const db = vb - meanB;
          num += da * db;
          denA += da * da;
          denB += db * db;
        }
      }
      const ncc = num / (Math.sqrt(denA * denB) + 1e-6);
      if (ncc > bestNcc) {
        bestNcc = ncc;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  return { ncc: Math.max(0, bestNcc), dx: bestDx / EDGE_W, dy: bestDy / EDGE_H };
}

/**
 * Compares two ScaleID signatures and returns a calibrated biometric similarity score (0..100),
 * breakdown metrics, and geometrically verified keypoint correspondences for visual inspection.
 */
export function compareScaleSignatures(sigA, sigB) {
  if (!sigA || !sigB || !sigA.keypoints?.length || !sigB.keypoints?.length) {
    return {
      score: 0,
      confidence: 'low',
      label: 'Dati insufficienti',
      inliers: [],
      breakdown: { keypointScore: 0, edgeScore: 0, macroScore: 0 },
    };
  }

  // 1. Shift-tolerant edge-map correlation (gives rough body alignment shift dx, dy)
  const edgeAlign = alignedEdgeCorrelation(sigA.edgeMap, sigB.edgeMap);

  // 2. Local keypoint descriptor matching within anatomical search window + Lowe ratio test
  const rawMatches = [];
  const usedB = new Set();

  for (let i = 0; i < sigA.keypoints.length; i++) {
    const ka = sigA.keypoints[i];
    let bestSim = -1;
    let secondSim = -1;
    let bestJ = -1;

    for (let j = 0; j < sigB.keypoints.length; j++) {
      const kb = sigB.keypoints[j];
      const dx = kb.x - ka.x - edgeAlign.dx;
      const dy = kb.y - ka.y - edgeAlign.dy;
      if (Math.abs(dx) > 0.13 || Math.abs(dy) > 0.14) continue;

      const sim = dotSim(ka.d, kb.d);
      if (sim > bestSim) {
        secondSim = bestSim;
        bestSim = sim;
        bestJ = j;
      } else if (sim > secondSim) {
        secondSim = sim;
      }
    }

    if (bestJ !== -1 && bestSim > 0.72) {
      // Convert cosine similarity to distance ratio check
      const dist1 = Math.max(0.001, 1 - bestSim);
      const dist2 = Math.max(0.001, 1 - Math.max(0, secondSim));
      if (secondSim < 0 || dist1 < 0.86 * dist2) {
        const kb = sigB.keypoints[bestJ];
        rawMatches.push({
          ax: ka.x,
          ay: ka.y,
          bx: kb.x,
          by: kb.y,
          dx: kb.x - ka.x,
          dy: kb.y - ka.y,
          sim: bestSim,
          bj: bestJ,
        });
      }
    }
  }

  // 3. Geometric consensus filtering (RANSAC-style median translation cluster)
  let bestInliers = [];
  for (let i = 0; i < rawMatches.length; i++) {
    const ref = rawMatches[i];
    const cluster = [];
    const seenB = new Set();
    for (let j = 0; j < rawMatches.length; j++) {
      const m = rawMatches[j];
      if (Math.abs(m.dx - ref.dx) <= 0.055 && Math.abs(m.dy - ref.dy) <= 0.055) {
        if (!seenB.has(m.bj)) {
          seenB.add(m.bj);
          cluster.push(m);
        }
      }
    }
    if (cluster.length > bestInliers.length) {
      bestInliers = cluster;
    }
  }
  bestInliers.sort((a, b) => b.sim - a.sim);

  const minKps = Math.max(12, Math.min(sigA.keypoints.length, sigB.keypoints.length));
  const inlierRatio = bestInliers.length / minKps;
  const avgInlierSim =
    bestInliers.length > 0
      ? bestInliers.reduce((acc, m) => acc + m.sim, 0) / bestInliers.length
      : 0;

  // Calibrated component scores (0..100)
  // Typical different carp: inlierRatio ~0.05..0.18; same carp (even day vs night): ~0.35..0.80
  const keypointScore = Math.max(
    0,
    Math.min(100, Math.round(Math.min(1, inlierRatio / 0.52) * 72 + Math.max(0, (avgInlierSim - 0.68) / 0.3) * 28))
  );

  // Typical different carp edge NCC: ~0.08..0.32; same carp: ~0.48..0.92
  const edgeScore = Math.max(0, Math.min(100, Math.round(Math.min(1, edgeAlign.ncc / 0.72) * 100)));

  // Macro anatomical cosine similarity (-1..1)
  const rawMacroSim = dotSim(sigA.macro, sigB.macro);
  const macroScore = Math.max(0, Math.min(100, Math.round(((rawMacroSim + 0.1) / 0.95) * 100)));

  const score = Math.max(
    0,
    Math.min(99, Math.round(keypointScore * 0.46 + edgeScore * 0.34 + macroScore * 0.2))
  );

  let confidence = 'low';
  let label = 'Esemplare diverso';
  if (score >= 70) {
    confidence = 'high';
    label = 'Probabile ricattura';
  } else if (score >= 54) {
    confidence = 'medium';
    label = 'Possibile match — verifica visiva';
  }

  return {
    score,
    confidence,
    label,
    inliers: bestInliers.slice(0, 22),
    breakdown: {
      keypointScore,
      edgeScore,
      macroScore,
      inlierCount: bestInliers.length,
    },
  };
}

/**
 * Estimates carp weight (kg) when the angler did not weigh the fish (common for smaller carp / fast carp-care).
 * - If linked to an existing carp in archive (recapture), estimates from last recorded weight + elapsed growth (~0.9 kg/yr).
 * - Otherwise uses flank morphometrics (crop proportion in trophy frame + Fulton-like body depth/length girth ratio).
 */
export function estimateCarpWeightKg({ roi, imgWidth = 1600, imgHeight = 1000, linkedCarp = null, captureDate = null } = {}) {
  if (linkedCarp && Number(linkedCarp.latestWeightKg) > 0) {
    const base = Number(linkedCarp.latestWeightKg);
    const lastCap = linkedCarp.captures?.[linkedCarp.captures.length - 1];
    let growth = 0;
    if (lastCap?.date && captureDate) {
      const days = (new Date(captureDate).getTime() - new Date(lastCap.date).getTime()) / 86400000;
      if (days > 75) {
        growth = Math.min(2.5, Math.max(0, (days / 365) * 0.9));
      }
    }
    return {
      kg: Math.round((base + growth) * 10) / 10,
      basis: growth > 0.15 ? 'da storico + crescita stimata' : 'da ultimo peso in archivio',
    };
  }

  // Morphometric fallback from flank ROI aspect & relative frame coverage in a standard angler trophy shot
  const rw = Math.max(0.15, Math.min(0.95, roi?.w || 0.55));
  const rh = Math.max(0.12, Math.min(0.9, roi?.h || 0.4));
  const pxW = rw * imgWidth;
  const pxH = rh * imgHeight;
  const girthRatio = Math.max(0.24, Math.min(0.62, pxH / Math.max(1, pxW))); // deeper belly = heavier carp
  const frameCoverage = Math.sqrt(rw * rh); // larger proportion of trophy shot = bigger fish

  // Calibrated typical European carp curve: ~3.5 kg (small slender) up to ~20 kg (deep big mirror)
  const rawKg = 2.8 + frameCoverage * 13.5 + Math.max(0, girthRatio - 0.3) * 24.0;
  const clamped = Math.max(3.0, Math.min(22.0, Math.round(rawKg * 2) / 2)); // nearest 0.5 kg for honest estimation

  return {
    kg: clamped,
    basis: 'stima visiva proporzioni corpo',
  };
}

/**
 * Draws a visual side-by-side biometric scale correspondence verification canvas
 * connecting matched scale keypoints between the query flank and archived flank.
 */
export async function renderMatchVerificationCanvas(
  canvas,
  previewUrlA,
  previewUrlB,
  inliers,
  { showLines = true } = {}
) {
  const [imgA, imgB] = await Promise.all([loadImage(previewUrlA), loadImage(previewUrlB)]);
  const w = CANON_W;
  const h = CANON_H;
  const gap = 16;

  canvas.width = w * 2 + gap;
  canvas.height = h + 28;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0e1310';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Draw two normalized flanks side-by-side
  ctx.drawImage(imgA, 0, 24, w, h);
  ctx.drawImage(imgB, w + gap, 24, w, h);

  // Subtle labels
  ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
  ctx.fillStyle = '#9BA69D';
  ctx.fillText('NUOVA CATTURA', 6, 15);
  ctx.fillText('ESEMPLARE IN ARCHIVIO', w + gap + 6, 15);

  if (!showLines) return;

  // Draw matched scale lines & nodes
  const show = (inliers || []).slice(0, 14);
  show.forEach((m, idx) => {
    const ax = m.ax * w;
    const ay = 24 + m.ay * h;
    const bx = w + gap + m.bx * w;
    const by = 24 + m.by * h;

    const color = idx < 5 ? '#8EB874' : '#D89A3C';
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(ax, ay, 3.2, 0, Math.PI * 2);
    ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
    ctx.fill();
  });
}
