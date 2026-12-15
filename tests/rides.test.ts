import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DRIVER_DAYS_BACK,
  RIDE_DAYS_BACK_OPTIONS,
  driverAllowedDateOptions,
  driverWindowCutoffISO,
  driverWindowStartISO,
  fmtWeekdayDayMon,
  fmtWeekdayFullDate,
  fmtWeekdayShort,
  isDateInDriverWindow,
  normalizeRideDaysBack,
  toISTDateISO,
} from '../src/utils/ridesUtils';

test('normalizeRideDaysBack accepts 1, 2, 3, 7 and defaults everything else to 2', () => {
  assert.deepEqual(RIDE_DAYS_BACK_OPTIONS, [1, 2, 3, 7]);
  assert.equal(DEFAULT_DRIVER_DAYS_BACK, 2);
  for (const n of [1, 2, 3, 7] as const) {
    assert.equal(normalizeRideDaysBack(n), n);
  }
  assert.equal(normalizeRideDaysBack(0), 2);
  assert.equal(normalizeRideDaysBack(5), 2);
  assert.equal(normalizeRideDaysBack('3'), 2);
  assert.equal(normalizeRideDaysBack(undefined), 2);
  assert.equal(normalizeRideDaysBack(null), 2);
});

test('driverWindowStartISO and driverWindowCutoffISO compute India calendar dates accurately', () => {
  // 2026-12-14 14:30 IST = 2026-12-14T09:00:00Z (Monday)
  const now = new Date('2026-12-14T09:00:00.000Z');
  assert.equal(toISTDateISO(now), '2026-12-14');

  assert.equal(driverWindowStartISO(1, now), '2026-12-14');
  assert.equal(driverWindowCutoffISO(1, now), '2026-12-13');

  assert.equal(driverWindowStartISO(2, now), '2026-12-13');
  assert.equal(driverWindowCutoffISO(2, now), '2026-12-12');

  assert.equal(driverWindowStartISO(3, now), '2026-12-12');
  assert.equal(driverWindowCutoffISO(3, now), '2026-12-11');

  assert.equal(driverWindowStartISO(7, now), '2026-12-08');
  assert.equal(driverWindowCutoffISO(7, now), '2026-12-07');
});

test('isDateInDriverWindow allows only [today - (daysBack - 1), today] in IST', () => {
  // 2026-12-14 00:15 IST = 2026-12-13T18:45:00Z (Monday early morning in IST)
  const now = new Date('2026-12-13T18:45:00.000Z');
  assert.equal(toISTDateISO(now), '2026-12-14');

  assert.equal(isDateInDriverWindow('2026-12-14', 1, now), true);
  assert.equal(isDateInDriverWindow('2026-12-13', 1, now), false);
  assert.equal(isDateInDriverWindow('2026-12-15', 1, now), false);

  assert.equal(isDateInDriverWindow('2026-12-14', 2, now), true);
  assert.equal(isDateInDriverWindow('2026-12-13', 2, now), true);
  assert.equal(isDateInDriverWindow('2026-12-12', 2, now), false);

  assert.equal(isDateInDriverWindow('2026-12-08', 7, now), true);
  assert.equal(isDateInDriverWindow('2026-12-07', 7, now), false);
  assert.equal(isDateInDriverWindow('invalid', 7, now), false);
});

test('driverAllowedDateOptions produces Today, Yesterday, and short-weekday dated options', () => {
  const now = new Date('2026-12-14T09:00:00.000Z');

  assert.deepEqual(driverAllowedDateOptions(1, now), [
    { iso: '2026-12-14', label: 'Today', subLabel: '14 Dec' },
  ]);

  assert.deepEqual(driverAllowedDateOptions(2, now), [
    { iso: '2026-12-14', label: 'Today', subLabel: '14 Dec' },
    { iso: '2026-12-13', label: 'Yesterday', subLabel: '13 Dec' },
  ]);

  assert.deepEqual(driverAllowedDateOptions(3, now), [
    { iso: '2026-12-14', label: 'Today', subLabel: '14 Dec' },
    { iso: '2026-12-13', label: 'Yesterday', subLabel: '13 Dec' },
    { iso: '2026-12-12', label: '12 Dec', subLabel: 'Sat' },
  ]);

  const seven = driverAllowedDateOptions(7, now);
  assert.equal(seven.length, 7);
  assert.equal(seven[6].iso, '2026-12-08');
  assert.equal(seven[6].label, '8 Dec');
  assert.equal(seven[6].subLabel, 'Tue');
});

test('weekday date formatters render exact IST weekday strings', () => {
  assert.equal(fmtWeekdayShort('2026-12-13'), 'Sun');
  assert.equal(fmtWeekdayDayMon('2026-12-13'), 'Sun, 13 Dec');
  assert.equal(fmtWeekdayFullDate('2026-12-14'), 'Monday, 14 December 2026');
  assert.equal(fmtWeekdayDayMon('2026-12-08'), 'Tue, 8 Dec');
});
