import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ARCHIVE_FILTERS,
  captureMatchesFilters,
  classifyPressureTrend,
  classifySkyCondition,
  filterAndSortArchive,
  getSeasonFromDate,
} from '../src/ui/archiveFilters.js';

const NOW = new Date(2026, 4, 20); // 2026-05-20 (Spring)

const SAMPLE_CARPS = [
  {
    id: 'carp_regina',
    name: 'La Regina del Salice',
    maxWeightKg: 19.1,
    updatedAt: 2000,
    captures: [
      {
        id: 'cap_1',
        date: '2025-05-14',
        time: '06:35',
        weightKg: 17.6,
        weightEstimated: false,
        weather: { condition: 'Parzialmente nuvoloso', pressureTrend: 'in calo', pressureHpa: 1012 },
      },
      {
        id: 'cap_2',
        date: '2026-05-10',
        time: '22:15',
        weightKg: 19.1,
        weightEstimated: true,
        weather: { condition: 'Pioggia moderata', pressureTrend: 'in calo', pressureHpa: 1007 },
      },
    ],
  },
  {
    id: 'carp_lineare',
    name: 'La Lineare',
    maxWeightKg: 14.2,
    updatedAt: 1500,
    captures: [
      {
        id: 'cap_3',
        date: '2025-09-22',
        time: '17:15',
        weightKg: 14.2,
        weightEstimated: false,
        weather: { condition: 'Coperto', pressureTrend: 'stabile', pressureHpa: 1018 },
      },
    ],
  },
  {
    id: 'carp_solare',
    name: 'Specchi d’Inverno',
    maxWeightKg: 12.0,
    updatedAt: 1000,
    captures: [
      {
        id: 'cap_4',
        date: '2026-01-12',
        time: '11:00',
        weightKg: 12.0,
        weightEstimated: false,
        weather: { condition: 'Sereno', pressureTrend: 'in rialzo', pressureHpa: 1026 },
      },
      {
        id: 'cap_5',
        date: '2025-07-04',
        time: '08:00',
        weightKg: 11.1,
        weightEstimated: false,
        weather: null,
      },
    ],
  },
];

test('classifySkyCondition maps Italian WMO conditions accurately', () => {
  assert.equal(classifySkyCondition('Sereno'), 'clear');
  assert.equal(classifySkyCondition('Prevalentemente sereno'), 'clear');
  assert.equal(classifySkyCondition('Parzialmente nuvoloso'), 'cloudy');
  assert.equal(classifySkyCondition('Coperto'), 'cloudy');
  assert.equal(classifySkyCondition('Nebbia con brina'), 'cloudy');
  assert.equal(classifySkyCondition('Variabile'), 'cloudy');
  assert.equal(classifySkyCondition('Pioviggine leggera'), 'rain');
  assert.equal(classifySkyCondition('Pioggia forte'), 'rain');
  assert.equal(classifySkyCondition('Rovesci moderati'), 'rain');
  assert.equal(classifySkyCondition('Temporale con grandine'), 'rain');
  assert.equal(classifySkyCondition('Neve debole'), 'rain');
  assert.equal(classifySkyCondition(null), null);
  assert.equal(classifySkyCondition(''), null);
});

test('classifyPressureTrend maps barometric trends', () => {
  assert.equal(classifyPressureTrend('in calo'), 'falling');
  assert.equal(classifyPressureTrend('stabile'), 'steady');
  assert.equal(classifyPressureTrend('in rialzo'), 'rising');
  assert.equal(classifyPressureTrend(undefined), null);
});

test('getSeasonFromDate resolves all 4 meteorological seasons', () => {
  assert.equal(getSeasonFromDate('2025-03-01'), 'spring');
  assert.equal(getSeasonFromDate('2025-05-31'), 'spring');
  assert.equal(getSeasonFromDate('2025-06-15'), 'summer');
  assert.equal(getSeasonFromDate('2025-09-22'), 'autumn');
  assert.equal(getSeasonFromDate('2025-12-20'), 'winter');
  assert.equal(getSeasonFromDate('2026-01-12'), 'winter');
  assert.equal(getSeasonFromDate('2026-02-28'), 'winter');
  assert.equal(getSeasonFromDate('invalid'), null);
});

test('unfiltered archive computes all 6 KPIs including estimated weights and recaptures', () => {
  const res = filterAndSortArchive(SAMPLE_CARPS, DEFAULT_ARCHIVE_FILTERS, NOW);
  assert.equal(res.activeFilterCount, 0);
  assert.equal(res.stats.uniqueCount, 3);
  assert.equal(res.stats.captureCount, 5);
  assert.equal(res.stats.recaptureCount, 2);
  assert.equal(res.stats.pbKg, 19.1);
  // 17.6 + 19.1 + 14.2 + 12.0 + 11.1 = 74.0 -> avg = 14.8
  assert.equal(res.stats.totalWeightKg, 74.0);
  assert.equal(res.stats.avgWeightKg, 14.8);
  // Default sort: recent -> Regina (2026-05-10), Solare (2026-01-12), Lineare (2025-09-22)
  assert.deepEqual(
    res.items.map((i) => i.carp.id),
    ['carp_regina', 'carp_solare', 'carp_lineare']
  );
});

test('period filter: 30d and year filter individual captures accurately', () => {
  const last30 = filterAndSortArchive(SAMPLE_CARPS, { ...DEFAULT_ARCHIVE_FILTERS, period: '30d' }, NOW);
  assert.equal(last30.activeFilterCount, 1);
  assert.equal(last30.stats.uniqueCount, 1);
  assert.equal(last30.stats.captureCount, 1);
  assert.equal(last30.stats.pbKg, 19.1);
  assert.equal(last30.stats.avgWeightKg, 19.1);
  assert.equal(last30.stats.totalWeightKg, 19.1);
  assert.ok(last30.items[0].matchingIds.has('cap_2'));
  assert.ok(!last30.items[0].matchingIds.has('cap_1'));

  const thisYear = filterAndSortArchive(SAMPLE_CARPS, { ...DEFAULT_ARCHIVE_FILTERS, period: 'year' }, NOW);
  assert.equal(thisYear.stats.uniqueCount, 2);
  assert.equal(thisYear.stats.captureCount, 2);
  assert.equal(thisYear.stats.recaptureCount, 0);
  assert.equal(thisYear.stats.totalWeightKg, 31.1); // 19.1 + 12.0
  assert.equal(thisYear.stats.avgWeightKg, 15.6); // 31.1 / 2 = 15.55 -> 15.6
});

test('AND combination across period + sky + pressure filters and excludes weatherless captures when weather filter is active', () => {
  // Captures without weather (cap_5 in summer) must not match when sky filter is active
  const summerCloudy = filterAndSortArchive(
    SAMPLE_CARPS,
    { ...DEFAULT_ARCHIVE_FILTERS, period: 'summer', sky: 'cloudy' },
    NOW
  );
  assert.equal(summerCloudy.items.length, 0);
  assert.equal(summerCloudy.stats.uniqueCount, 0);
  assert.equal(summerCloudy.stats.pbKg, 0);

  // Summer without weather filter returns cap_5
  const summerAll = filterAndSortArchive(
    SAMPLE_CARPS,
    { ...DEFAULT_ARCHIVE_FILTERS, period: 'summer' },
    NOW
  );
  assert.equal(summerAll.items.length, 1);
  assert.ok(summerAll.items[0].matchingIds.has('cap_5'));

  // Spring + rain + falling -> only cap_2 of Regina
  const combo = filterAndSortArchive(
    SAMPLE_CARPS,
    { period: 'spring', sky: 'rain', pressure: 'falling', sort: 'recent' },
    NOW
  );
  assert.equal(combo.activeFilterCount, 3);
  assert.equal(combo.items.length, 1);
  assert.equal(combo.items[0].carp.id, 'carp_regina');
  assert.deepEqual([...combo.items[0].matchingIds], ['cap_2']);
  assert.equal(combo.stats.totalWeightKg, 19.1);
});

test('sorting supports weight descending and captures descending', () => {
  const byWeight = filterAndSortArchive(
    SAMPLE_CARPS,
    { ...DEFAULT_ARCHIVE_FILTERS, sort: 'weight' },
    NOW
  );
  assert.deepEqual(
    byWeight.items.map((i) => i.carp.id),
    ['carp_regina', 'carp_lineare', 'carp_solare']
  );

  const byCaptures = filterAndSortArchive(
    SAMPLE_CARPS,
    { ...DEFAULT_ARCHIVE_FILTERS, sort: 'captures' },
    NOW
  );
  // Regina (2, more recent) -> Solare (2, older) -> Lineare (1)
  assert.deepEqual(
    byCaptures.items.map((i) => i.carp.id),
    ['carp_regina', 'carp_solare', 'carp_lineare']
  );
});

test('handles empty archive cleanly', () => {
  const empty = filterAndSortArchive([], DEFAULT_ARCHIVE_FILTERS, NOW);
  assert.equal(empty.items.length, 0);
  assert.deepEqual(empty.stats, {
    uniqueCount: 0,
    captureCount: 0,
    recaptureCount: 0,
    pbKg: 0,
    avgWeightKg: 0,
    totalWeightKg: 0,
  });
  assert.equal(captureMatchesFilters(null, DEFAULT_ARCHIVE_FILTERS, NOW), false);
});
