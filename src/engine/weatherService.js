/**
 * Privacy-First Weather & Barometric Pressure Service (Open-Meteo ECMWF/ICON + Windy deep-link).
 * - Fetches live or historical weather (temperature, sea-level pressure hPa + 3h trend,
 *   wind direction compass + degrees + speed + gusts, weather condition).
 * - Coordinates stay 100% local on the angler's phone (never sent to any private backend).
 * - Builds a 1-tap Windy.com URL centered on the catch coordinates with wind/pressure overlay.
 */

const COMPASS_IT = [
  { code: 'N', name: 'Tramontana (N)', arrow: '↓' },
  { code: 'NE', name: 'Grecale (NE)', arrow: '↙' },
  { code: 'E', name: 'Levante (E)', arrow: '←' },
  { code: 'SE', name: 'Scirocco (SE)', arrow: '↖' },
  { code: 'S', name: 'Ostro (S)', arrow: '↑' },
  { code: 'SO', name: 'Libeccio (SO)', arrow: '↗' },
  { code: 'O', name: 'Ponente (O)', arrow: '→' },
  { code: 'NO', name: 'Maestrale (NO)', arrow: '↘' },
];

export function degreesToWindCompass(deg) {
  if (!Number.isFinite(deg)) return { code: '--', name: 'Vento N/D', arrow: '·', deg: null };
  const norm = ((deg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  return { ...COMPASS_IT[idx], deg: Math.round(norm) };
}

export function wmoCodeToItalian(code) {
  const map = {
    0: 'Sereno',
    1: 'Prevalentemente sereno',
    2: 'Parzialmente nuvoloso',
    3: 'Coperto',
    45: 'Nebbia',
    48: 'Nebbia con brina',
    51: 'Pioviggine leggera',
    53: 'Pioviggine',
    55: 'Pioviggine intensa',
    61: 'Pioggia debole',
    63: 'Pioggia moderata',
    65: 'Pioggia forte',
    71: 'Neve debole',
    73: 'Neve',
    80: 'Rovesci deboli',
    81: 'Rovesci moderati',
    82: 'Rovesci forti',
    95: 'Temporale',
    96: 'Temporale con grandine',
    99: 'Temporale forte',
  };
  return map[code] || 'Variabile';
}

export function buildWindyUrl(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 'https://www.windy.com/';
  const la = lat.toFixed(4);
  const lo = lon.toFixed(4);
  return `https://www.windy.com/${la}/${lo}?wind,${la},${lo},12`;
}

/**
 * Requests current smartphone GPS coordinates with a clean timeout.
 */
export function getCurrentPosition(timeoutMs = 7000) {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: Math.round(pos.coords.latitude * 100000) / 100000,
          lon: Math.round(pos.coords.longitude * 100000) / 100000,
          accuracy: Math.round(pos.coords.accuracy || 0),
        });
      },
      () => resolve(null),
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 180000 }
    );
  });
}

/**
 * Fetches weather, barometric pressure (hPa + 3h trend), and wind direction/speed
 * for a given lat/lon and date/time (live forecast if recent, archive API if older than 5 days).
 */
export async function fetchCatchWeather({ lat, lon, date, time }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const todayStr = new Date().toISOString().slice(0, 10);
  const targetDate = date || todayStr;
  const targetHour = time ? Math.max(0, Math.min(23, parseInt(time.split(':')[0], 10) || 12)) : new Date().getHours();

  const diffDays = Math.round((new Date(todayStr).getTime() - new Date(targetDate).getTime()) / 86400000);
  const useArchive = diffDays > 4;

  const baseUrl = useArchive
    ? 'https://archive-api.open-meteo.com/v1/archive'
    : 'https://api.open-meteo.com/v1/forecast';

  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly: 'temperature_2m,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code',
    timezone: 'auto',
    wind_speed_unit: 'kmh',
  });

  if (useArchive) {
    params.set('start_date', targetDate);
    params.set('end_date', targetDate);
  } else {
    params.set('past_days', String(Math.max(1, Math.min(5, diffDays + 1))));
    params.set('forecast_days', '1');
  }

  const resp = await fetch(`${baseUrl}?${params.toString()}`);
  if (!resp.ok) throw new Error(`Meteo HTTP ${resp.status}`);
  const data = await resp.json();

  const times = data?.hourly?.time || [];
  if (!times.length) return null;

  const wantedPrefix = `${targetDate}T${String(targetHour).padStart(2, '0')}`;
  let idx = times.findIndex((t) => t.startsWith(wantedPrefix));
  if (idx < 0) {
    // Fallback to nearest timestamp on targetDate or last available hour
    idx = times.findIndex((t) => t.startsWith(targetDate));
    if (idx < 0) idx = times.length - 1;
  }

  const h = data.hourly;
  const tempC = h.temperature_2m?.[idx];
  const pressureHpa = h.pressure_msl?.[idx];
  const prevPressure = idx >= 3 ? h.pressure_msl?.[idx - 3] : null;
  const windKmh = h.wind_speed_10m?.[idx];
  const gustsKmh = h.wind_gusts_10m?.[idx];
  const windDeg = h.wind_direction_10m?.[idx];
  const weatherCode = h.weather_code?.[idx];

  let pressureTrend = 'stabile';
  let pressureArrow = '→';
  if (Number.isFinite(pressureHpa) && Number.isFinite(prevPressure)) {
    const delta = pressureHpa - prevPressure;
    if (delta >= 0.8) {
      pressureTrend = 'in salita';
      pressureArrow = '↑';
    } else if (delta <= -0.8) {
      pressureTrend = 'in calo';
      pressureArrow = '↓';
    }
  }

  const compass = degreesToWindCompass(windDeg);

  return {
    lat,
    lon,
    date: targetDate,
    time: time || `${String(targetHour).padStart(2, '0')}:00`,
    tempC: Number.isFinite(tempC) ? Math.round(tempC * 10) / 10 : null,
    pressureHpa: Number.isFinite(pressureHpa) ? Math.round(pressureHpa) : null,
    pressureTrend,
    pressureArrow,
    windKmh: Number.isFinite(windKmh) ? Math.round(windKmh) : null,
    gustsKmh: Number.isFinite(gustsKmh) ? Math.round(gustsKmh) : null,
    windDeg: compass.deg,
    windCode: compass.code,
    windName: compass.name,
    windArrow: compass.arrow,
    condition: wmoCodeToItalian(weatherCode),
    windyUrl: buildWindyUrl(lat, lon),
    source: useArchive ? 'Open-Meteo Storico (ECMWF)' : 'Open-Meteo Live (ECMWF)',
    fetchedAt: Date.now(),
  };
}
