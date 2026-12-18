import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allExpenseTypes,
  buildExpenseLedger,
  buildExpenseReport,
  expenseLedgerMonths,
  checkNewExpenseName,
  DEFAULT_EXPENSE_TYPES,
  shiftMonth,
} from '../src/utils/expenseUtils';
import type { CashEntry } from '../src/types/inventory';

const types = allExpenseTypes([{ id: 'c1', name: 'Repairs' }]);
let n = 0;
const entry = (o: Partial<CashEntry>): CashEntry => ({
  id: 'e' + ++n,
  accountId: 'a1',
  date: '2026-12-10',
  kind: 'out',
  amount: 100,
  title: 'x',
  note: '',
  source: 'manual',
  createdByUid: 'u',
  createdByName: 'U',
  createdAt: null,
  ...o,
});

test('built-in types come first, custom ones after', () => {
  assert.deepEqual(types.slice(0, 5).map((t) => t.name), DEFAULT_EXPENSE_TYPES.map((t) => t.name));
  assert.equal(types[5].name, 'Repairs');
});

test('report adds up paid, takes off refunds, and counts salary and rides automatically', () => {
  const entries = [
    entry({ expenseId: 'default-rent', amount: 45000 }),
    entry({ expenseId: 'default-office', amount: 10640 }),
    entry({ expenseId: 'default-office', amount: 1300, kind: 'in' }),
    entry({ linkType: 'staff_payment', linkId: 's1', source: 'payment', amount: 284500 }),
    entry({ linkType: 'driver_payment', linkId: 'd1', source: 'payment', amount: 31200 }),
    entry({ linkType: 'customer_payment', linkId: 'c1', source: 'payment', kind: 'in', amount: 99999 }),
    entry({ amount: 777 }), // plain name entry: not an expense
    entry({ expenseId: 'default-gas', amount: 500, date: '2026-11-30' }), // other month
  ];
  const r = buildExpenseReport(entries, types, '2026-12');
  const row = (k: string) => r.rows.find((x) => x.key === k)!;
  assert.equal(row('salary').net, 284500);
  assert.equal(row('rides').net, 31200);
  assert.equal(row('default-rent').net, 45000);
  assert.equal(row('default-office').paid, 10640);
  assert.equal(row('default-office').received, 1300);
  assert.equal(row('default-office').net, 9340);
  assert.equal(row('default-office').count, 2);
  assert.equal(row('default-gas').net, 0);
  assert.equal(r.total, 284500 + 31200 + 45000 + 9340);
  assert.equal(r.autoTotal, 315700);
  assert.equal(r.typedTotal, 54340);
  assert.equal(row('salary').share, Math.round((284500 / r.total) * 1000) / 10);
});

test('an entry whose type is gone stays visible under its saved name', () => {
  const r = buildExpenseReport([entry({ expenseId: 'gone', title: 'Old type', amount: 250 })], types, '2026-12');
  const row = r.rows.find((x) => x.key === 'gone')!;
  assert.equal(row.name, 'Old type');
  assert.equal(r.total, 250);
});

test('empty month has no shares and no total', () => {
  const r = buildExpenseReport([], types, '2026-12');
  assert.equal(r.total, 0);
  assert.ok(r.rows.every((x) => x.share === 0));
});

test('new expense names are checked', () => {
  assert.equal(checkNewExpenseName('Tea', types), null);
  assert.ok(checkNewExpenseName('  ', types));
  assert.ok(checkNewExpenseName('rent', types));
  assert.ok(checkNewExpenseName('Salary', types));
  assert.ok(checkNewExpenseName('rides', types));
  assert.ok(checkNewExpenseName('x'.repeat(61), types));
});

test('shiftMonth crosses years', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-12', 0), '2026-12');
});

test('ledger lists one expense with a running total and takes refunds off', () => {
  const es = [
    entry({ expenseId: 'default-rent', date: '2026-12-05', amount: 1000, note: 'Dec rent' }),
    entry({ expenseId: 'default-rent', date: '2026-12-09', amount: 300, kind: 'in', note: 'Refund' }),
    entry({ expenseId: 'default-light', date: '2026-12-06', amount: 500 }),
    entry({ expenseId: 'default-rent', date: '2026-11-05', amount: 900 }),
  ];
  const led = buildExpenseLedger(es, 'default-rent', '2026-12');
  assert.deepEqual(led.rows.map((r) => r.balance), [1000, 700]);
  assert.equal(led.paid, 1000);
  assert.equal(led.received, 300);
  assert.equal(led.net, 700);
  assert.deepEqual(expenseLedgerMonths(es, 'default-rent', '2026-12'), ['2026-12', '2026-11']);
});

test('salary and rides ledgers come from staff and driver payments', () => {
  const es = [
    entry({ linkType: 'staff_payment', title: 'Rakesh', amount: 5000 }),
    entry({ linkType: 'driver_payment', title: 'Ramu', amount: 700 }),
    entry({ linkType: 'customer_payment', kind: 'in', amount: 99 }),
  ];
  assert.equal(buildExpenseLedger(es, 'salary', '2026-12').net, 5000);
  assert.equal(buildExpenseLedger(es, 'rides', '2026-12').rows.length, 1);
  assert.equal(buildExpenseLedger(es, 'default-rent', '2026-12').rows.length, 0);
});

test('a built-in type can be renamed or removed, custom ones too', () => {
  const t = allExpenseTypes([
    { id: 'default-light', name: 'Torrent' },
    { id: 'default-gas', name: 'Gas bill', removed: true },
    { id: 'c1', name: 'Repairs' },
    { id: 'c2', name: 'Old', removed: true },
  ]);
  const names = t.map((x) => x.name);
  assert.ok(names.includes('Torrent'));
  assert.ok(!names.includes('Light bill'));
  assert.ok(!names.includes('Gas bill'));
  assert.ok(!names.includes('Old'));
  assert.equal(t.find((x) => x.id === 'default-light')?.name, 'Torrent');
  assert.equal(names[names.length - 1], 'Repairs');
});

test('renaming to its own name is fine, to another existing name is not', () => {
  const t = allExpenseTypes([]);
  assert.equal(checkNewExpenseName('rent', t, 'default-rent'), null);
  assert.ok(checkNewExpenseName('Rent', t, 'default-light'));
});

test('a removed type keeps its old entries visible under the saved name', () => {
  const es = [entry({ expenseId: 'default-gas', title: 'Gas bill', amount: 400 })];
  const types2 = allExpenseTypes([{ id: 'default-gas', name: 'Gas bill', removed: true }]);
  const rep = buildExpenseReport(es, types2, '2026-12');
  assert.equal(rep.rows.find((r) => r.name === 'Gas bill')?.net, 400);
});
