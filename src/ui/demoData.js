/**
 * Real photo demo dataset (2 distinct mirror carps in archive + 1 night recapture photo of Carp A)
 * so the angler can test Day-vs-Night biometric ScaleID immediately before uploading their own photos.
 */

import reginaDayUrl from '../assets/carp_regina_day.jpg';
import reginaNightUrl from '../assets/carp_regina_night.jpg';
import lineareDayUrl from '../assets/carp_lineare.jpg';
import { extractScaleSignature, loadImage } from '../engine/scaleIdEngine.js';
import { createCarpFromCapture, getAllCarps } from '../storage/archiveDb.js';

export const DEMO_PHOTOS = {
  reginaDay: {
    url: reginaDayUrl,
    roi: { x: 0.25, y: 0.21, w: 0.56, h: 0.48 },
    flank: 'left',
  },
  reginaNight: {
    url: reginaNightUrl,
    roi: { x: 0.25, y: 0.22, w: 0.56, h: 0.49 },
    flank: 'left',
  },
  lineareDay: {
    url: lineareDayUrl,
    roi: { x: 0.22, y: 0.27, w: 0.59, h: 0.44 },
    flank: 'left',
  },
};

export async function seedDemoArchive() {
  const existing = await getAllCarps();
  const hasRegina = existing.some((c) => c.name === 'La Regina del Salice');
  const hasLineare = existing.some((c) => c.name === 'La Lineare');

  let added = 0;

  if (!hasRegina) {
    const img = await loadImage(DEMO_PHOTOS.reginaDay.url);
    const sig = extractScaleSignature(img, DEMO_PHOTOS.reginaDay.roi, { flipHorizontal: false });
    await createCarpFromCapture(
      {
        name: 'La Regina del Salice',
        type: 'specchi',
        lake: 'Lago Verde — Posta 4 (Demo)',
        notes: 'Spalla con grappolo squame ben marcato, coda sana.',
      },
      {
        id: `cap_demo_regina_${Date.now()}`,
        date: '2025-05-14',
        weightKg: 17.6,
        flank: 'left',
        lake: 'Lago Verde — Posta 4 (Demo)',
        bait: 'Krill 20mm + Pop-up',
        notes: 'Cattura di mattina, acqua 16°C',
        photoUrl: DEMO_PHOTOS.reginaDay.url,
        signature: sig,
      }
    );
    added++;
  }

  if (!hasLineare) {
    const img = await loadImage(DEMO_PHOTOS.lineareDay.url);
    const sig = extractScaleSignature(img, DEMO_PHOTOS.lineareDay.roi, { flipHorizontal: false });
    await createCarpFromCapture(
      {
        name: 'La Lineare',
        type: 'lineare',
        lake: 'Lago Verde — Posta 7 (Demo)',
        notes: 'Linea laterale completa a squame regolari.',
      },
      {
        id: `cap_demo_lineare_${Date.now()}`,
        date: '2025-09-22',
        weightKg: 14.2,
        flank: 'left',
        lake: 'Lago Verde — Posta 7 (Demo)',
        bait: 'Tiger nut bilanciata',
        notes: 'Giornata nuvolosa, vento leggero',
        photoUrl: DEMO_PHOTOS.lineareDay.url,
        signature: sig,
      }
    );
    added++;
  }

  return added;
}
