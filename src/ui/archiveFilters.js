/**
 * Pure filtering, sorting, and KPI aggregation logic for the ScaleShot Archive.
 * Zero DOM dependencies so every edge case can be verified with automated tests.
 */

export const DEFAULT_ARCHIVE_FILTERS = Object.freeze({
  period: 'all', // 'all' | '30d' | 'year' | 'spring' | 'summer' | 'autumn' | 'winter'
  sky: 'all', // 'all' | 'clear' | 'cloudy' | 'rain'
  pressure: 'all', // 'all' | 'falling' | 'steady' | 'rising'
  sort: 'recent', // 'recent' | 'weight' | 'captures'
});

/**
 * Maps Italian WMO condition labels from weatherService.js into 3 macro sky groups.
 * Returns null when weather condition is missing or unrecognized.
 */
export function classifySkyCondition(condition) {
  if (!condition || typeof condition !== 'string') return null;
  const text = condition.trim().toLowerCase();
  if (!text) return null;

  if (text.includes('sereno')) return 'clear';
  if (
    text.includes('piogg') ||
    text.includes('piovigg') ||
    text.includes('rovesc') ||
    text.includes('temporal') ||
    text.includes('neve') ||
    text.includes('grandin')
  ) {
    return 'rain';
  }
  if (
    text.includes('nuvol') ||
    text.includes('coperto') ||
    text.includes('nebbia') ||
    text.includes('variabil')
  ) {
    return 'cloudy';
  }
  return null;
}

/**
 * Maps Italian barometric trend labels from weatherService.js into normalized keys.
 */
export function classifyPressureTrend(trend) {
  if (!trend || typeof trend !== 'string') return null;
  const text = trend.trim().toLowerCase();
  if (text.includes('calo')) return 'falling';
  if (text.includes('stabil')) return 'steady';
  if (text.includes('rialz')) return 'rising';
  return null;
}

/**
 * Parses a YYYY-MM-DD capture date safely in local calendar terms without timezone drift.
 */
export function parseCaptureDateParts(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return { year, month, day, dateObj: d };
}

/**
 * Meteorological seasons (Northern Hemisphere / Italy):
 * spring: Mar-May, summer: Jun-Aug, autumn: Sep-Nov, winter: Dec-Feb.
 */
export function getSeasonFromDate(dateStr) {
  const parts = parseCaptureDateParts(dateStr);
  if (!parts) return null;
  const { month } = parts;
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

export function countActiveFilters(filters = DEFAULT_ARCHIVE_FILTERS) {
  let count = 0;
  if (filters.period && filters.period !== 'all') count++;
  if (filters.sky && filters.sky !== 'all') count++;
  if (filters.pressure && filters.pressure !== 'all') count++;
  return count;
}

/**
 * Evaluates whether a single capture record matches the active Period, Sky, and Pressure filters (AND).
 */
export function captureMatchesFilters(capture, filters = DEFAULT_ARCHIVE_FILTERS, now = new Date()) {
  if (!capture) return false;
  const period = filters.period || 'all';
  const sky = filters.sky || 'all';
  const pressure = filters.pressure || 'all';

  if (period !== 'all') {
    const parts = parseCaptureDateParts(capture.date);
    if (!parts) return false;

    if (period === '30d') {
      const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const capMidnight = parts.dateObj.getTime();
      const diffDays = Math.floor((todayMidnight - capMidnight) / 86400000);
      if (diffDays < 0 || diffDays > 30) return false;
    } else if (period === 'year') {
      if (parts.year !== now.getFullYear()) return false;
    } else {
      const season = getSeasonFromDate(capture.date);
      if (season !== period) return false;
    }
  }

  if (sky !== 'all') {
    const capSky = classifySkyCondition(capture.weather?.condition);
    if (capSky !== sky) return false;
  }

  if (pressure !== 'all') {
    const capPressure = classifyPressureTrend(capture.weather?.pressureTrend);
    if (capPressure !== pressure) return false;
  }

  return true;
}

function getCaptureTimestamp(capture) {
  const parts = parseCaptureDateParts(capture?.date);
  if (!parts) return 0;
  let hours = 0;
  let mins = 0;
  if (typeof capture.time === 'string') {
    const tm = /^(\d{1,2}):(\d{2})/.exec(capture.time.trim());
    if (tm) {
      hours = Math.min(23, Number(tm[1]) || 0);
      mins = Math.min(59, Number(tm[2]) || 0);
    }
  }
  return new Date(parts.year, parts.month - 1, parts.day, hours, mins).getTime();
}

/**
 * Filters carps at single-capture granularity, computes reactive 6-KPI stats on matching captures,
 * and sorts the resulting carp entries.
 */
export function filterAndSortArchive(carps = [], filters = DEFAULT_ARCHIVE_FILTERS, now = new Date()) {
  const safeFilters = { ...DEFAULT_ARCHIVE_FILTERS, ...filters };
  const activeFilterCount = countActiveFilters(safeFilters);
  const items = [];

  let captureCount = 0;
  let pbKg = 0;
  let totalWeightKg = 0;
  let weightedCount = 0;

  for (const carp of carps) {
    const allCaptures = Array.isArray(carp.captures) ? carp.captures : [];
    const matchingCaptures =
      activeFilterCount === 0
        ? allCaptures
        : allCaptures.filter((cap) => captureMatchesFilters(cap, safeFilters, now));

    if (activeFilterCount > 0 && matchingCaptures.length === 0) {
      continue;
    }

    const matchingIds = new Set(matchingCaptures.map((c) => c.id).filter(Boolean));
    let carpMaxWeight = 0;
    let latestTs = 0;
    let latestMatchingCapture = null;

    for (const cap of matchingCaptures) {
      const w = Number(cap.weightKg);
      if (Number.isFinite(w) && w > 0) {
        totalWeightKg += w;
        weightedCount++;
        if (w > pbKg) pbKg = w;
        if (w > carpMaxWeight) carpMaxWeight = w;
      }
      const ts = getCaptureTimestamp(cap);
      if (ts >= latestTs) {
        latestTs = ts;
        latestMatchingCapture = cap;
      }
    }

    // Defensive fallback if a legacy carp has no captures array yet while no filters are active
    if (matchingCaptures.length === 0 && activeFilterCount === 0) {
      const fallbackMax = Number(carp.maxWeightKg) || 0;
      if (fallbackMax > pbKg) pbKg = fallbackMax;
      carpMaxWeight = fallbackMax;
    }

    captureCount += matchingCaptures.length;

    items.push({
      carp,
      matchingCaptures,
      matchingIds,
      latestMatchingCapture: latestMatchingCapture || allCaptures[allCaptures.length - 1] || null,
      maxMatchingWeightKg: carpMaxWeight,
      latestMatchingTs: latestTs || Number(carp.updatedAt) || 0,
    });
  }

  const sortMode = safeFilters.sort || 'recent';
  items.sort((a, b) => {
    if (sortMode === 'weight') {
      if (b.maxMatchingWeightKg !== a.maxMatchingWeightKg) {
        return b.maxMatchingWeightKg - a.maxMatchingWeightKg;
      }
      return b.latestMatchingTs - a.latestMatchingTs;
    }
    if (sortMode === 'captures') {
      if (b.matchingCaptures.length !== a.matchingCaptures.length) {
        return b.matchingCaptures.length - a.matchingCaptures.length;
      }
      return b.latestMatchingTs - a.latestMatchingTs;
    }
    // Default: 'recent'
    if (b.latestMatchingTs !== a.latestMatchingTs) {
      return b.latestMatchingTs - a.latestMatchingTs;
    }
    return (Number(b.carp.updatedAt) || 0) - (Number(a.carp.updatedAt) || 0);
  });

  const uniqueCount = items.length;
  const recaptureCount = Math.max(0, captureCount - uniqueCount);
  const roundedTotal = Math.round(totalWeightKg * 10) / 10;
  const avgWeightKg = weightedCount > 0 ? Math.round((totalWeightKg / weightedCount) * 10) / 10 : 0;

  return {
    items,
    activeFilterCount,
    stats: {
      uniqueCount,
      captureCount,
      recaptureCount,
      pbKg: Math.round(pbKg * 10) / 10,
      avgWeightKg,
      totalWeightKg: roundedTotal,
    },
  };
}
