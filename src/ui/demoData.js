/**
 * Real photo demo dataset (2 distinct mirror carps in archive + 1 night recapture photo of Carp A)
 * including realistic barometric pressure, wind direction, temperature, and Windy deep-links.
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
        time: '06:35',
        weightKg: 17.6,
        flank: 'left',
        lake: 'Lago Verde — Posta 4 (Demo)',
        bait: 'Krill 20mm + Pop-up',
        notes: 'Cattura di mattina, acqua 16°C',
        photoUrl: DEMO_PHOTOS.reginaDay.url,
        signature: sig,
        weather: {
          lat: 45.4642,
          lon: 10.6194,
          date: '2025-05-14',
          time: '06:35',
          tempC: 15.8,
          pressureHpa: 1012,
          pressureTrend: 'in calo',
          pressureArrow: '↓',
          windKmh: 11,
          gustsKmh: 19,
          windDeg: 225,
          windCode: 'SO',
          windName: 'Libeccio (SO)',
          windArrow: '↗',
          condition: 'Parzialmente nuvoloso',
          windyUrl: 'https://www.windy.com/45.4642/10.6194?wind,45.4642,10.6194,12',
          source: 'Open-Meteo Storico (ECMWF)',
        },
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
        time: '17:15',
        weightKg: 14.2,
        flank: 'left',
        lake: 'Lago Verde — Posta 7 (Demo)',
        bait: 'Tiger nut bilanciata',
        notes: 'Giornata nuvolosa, vento leggero',
        photoUrl: DEMO_PHOTOS.lineareDay.url,
        signature: sig,
        weather: {
          lat: 45.4642,
          lon: 10.6194,
          date: '2025-09-22',
          time: '17:15',
          tempC: 19.4,
          pressureHpa: 1018,
          pressureTrend: 'stabile',
          pressureArrow: '→',
          windKmh: 8,
          gustsKmh: 14,
          windDeg: 135,
          windCode: 'SE',
          windName: 'Scirocco (SE)',
          windArrow: '↖',
          condition: 'Coperto',
          windyUrl: 'https://www.windy.com/45.4642/10.6194?wind,45.4642,10.6194,12',
          source: 'Open-Meteo Storico (ECMWF)',
        },
      }
    );
    added++;
  }

  return added;
}
