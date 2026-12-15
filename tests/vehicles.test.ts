import assert from 'node:assert/strict';
import test from 'node:test';
import type { Sale } from '../src/types/inventory';
import {
  buildUsedBeforeVehicles,
  filterSavedVehicles,
  filterUsedVehicles,
  formatShortVehicleDate,
  matchSavedVehicleByName,
  normalizeVehicleNumber,
  vehicleNumberKey,
  type SavedVehicle,
} from '../src/utils/vehicles';

const SAVED: SavedVehicle[] = [
  {
    id: 'v1',
    name: 'Ramesh',
    number: 'GJ-03-AB-1234',
    numberKey: 'GJ03AB1234',
    createdBy: 'u1',
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'v2',
    name: 'Tempo Two',
    number: 'GJ-01-XY-9999',
    numberKey: 'GJ01XY9999',
    createdBy: 'u1',
    createdAt: '2026-12-02T10:00:00Z',
  },
];

const makeSale = (id: string, vehicleNumber: string | undefined, billDate: string, createdAt: string): Sale => ({
  id,
  invoiceNumber: `INV-${id}`,
  status: 'confirmed',
  customer: { name: 'Customer A' },
  lines: [],
  subtotal: 0,
  gstTotal: 0,
  grandTotal: 0,
  vehicleNumber,
  notes: `Bill Date: ${billDate}`,
  payments: [],
  amountPaid: 0,
  refunds: [],
  refundedTotal: 0,
  returnedQty: {},
  returnsTotal: 0,
  returnStatus: 'none',
  paymentStatus: 'unpaid',
  createdBy: 'u1',
  createdAt,
  updatedAt: createdAt,
});

test('normalizeVehicleNumber and vehicleNumberKey normalise spacing, dashes, and case', () => {
  assert.equal(normalizeVehicleNumber('  gj-03 ab 1234  '), 'GJ-03 AB 1234');
  assert.equal(vehicleNumberKey('  gj-03 ab-1234 '), 'GJ03AB1234');
  assert.equal(vehicleNumberKey('GJ 03-AB 1234'), 'GJ03AB1234');
});

test('formatShortVehicleDate formats YYYY-MM-DD as D Mon', () => {
  assert.equal(formatShortVehicleDate('2026-12-12'), '12 Dec');
  assert.equal(formatShortVehicleDate('2026-04-03'), '3 Apr');
  assert.equal(formatShortVehicleDate(''), '');
});

test('filterSavedVehicles matches name or number ignoring case, spaces, and dashes', () => {
  assert.equal(filterSavedVehicles(SAVED, '').length, 2);
  assert.deepEqual(
    filterSavedVehicles(SAVED, 'ramesh').map((v) => v.id),
    ['v1']
  );
  assert.deepEqual(
    filterSavedVehicles(SAVED, 'gj03 ab').map((v) => v.id),
    ['v1']
  );
  assert.deepEqual(
    filterSavedVehicles(SAVED, 'tempo-two').map((v) => v.id),
    ['v2']
  );
  assert.equal(filterSavedVehicles(SAVED, 'ZZZ').length, 0);
});

test('buildUsedBeforeVehicles deduplicates by numberKey, excludes saved vehicles, sorts newest bill date first, caps at limit', () => {
  const sales: Sale[] = [
    makeSale('1', 'gj-03 ab 1234', '2026-12-14', '2026-12-14T10:00:00Z'), // already in SAVED
    makeSale('2', 'gj-05-cc-1111', '2026-12-05', '2026-12-05T10:00:00Z'),
    makeSale('3', 'GJ05CC1111', '2026-12-12', '2026-12-12T10:00:00Z'), // newer bill date for same key
    makeSale('4', 'GJ-10-DD-2222', '2026-12-10', '2026-12-10T10:00:00Z'),
    makeSale('5', undefined, '2026-12-13', '2026-12-13T10:00:00Z'),
  ];

  for (let i = 0; i < 25; i++) {
    sales.push(makeSale(`extra-${i}`, `GJ-20-AA-${1000 + i}`, '2026-11-01', `2026-11-01T0${i % 9}:00:00Z`));
  }

  const used = buildUsedBeforeVehicles(sales, SAVED, 20);
  assert.equal(used.length, 20);
  assert.equal(used[0].numberKey, 'GJ05CC1111');
  assert.equal(used[0].billDateLabel, '12 Dec');
  assert.equal(used[1].numberKey, 'GJ10DD2222');
  assert.equal(used[1].billDateLabel, '10 Dec');
  assert.equal(used.some((u) => u.numberKey === 'GJ03AB1234'), false);

  const filtered = filterUsedVehicles(used, '10 dd');
  assert.deepEqual(filtered.map((u) => u.numberKey), ['GJ10DD2222']);
});

test('matchSavedVehicleByName resolves exact name ignoring case and extra whitespace', () => {
  assert.equal(matchSavedVehicleByName('  ramesh  ', SAVED)?.number, 'GJ-03-AB-1234');
  assert.equal(matchSavedVehicleByName('tempo   two', SAVED)?.number, 'GJ-01-XY-9999');
  assert.equal(matchSavedVehicleByName('Rames', SAVED), null);
  assert.equal(matchSavedVehicleByName('', SAVED), null);
});
