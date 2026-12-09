import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountBalance,
  balanceProblem,
  buildStatement,
  calculateOdInterest,
  checkAccounts,
  interestMismatch,
  interestPeriod,
} from '../src/utils/cashBankUtils';
import type { CashAccount, CashEntry, CustomerAdvance, DriverPayment, Purchase, Sale } from '../src/types/inventory';
import { buildCustomerAccounts } from '../src/components/trade/customerKhata';
import { findLinkedPayment, StaffLinkedEntry } from '../src/components/cashbank/paymentLinkMatch';

const acct = (over: Partial<CashAccount>): CashAccount => ({
  id: 'a1', name: 'Cash in hand', type: 'cash', subtitle: '', openingBalance: 0,
  createdByUid: 'u', createdByName: 'Test', createdAt: null, ...over,
});
let n = 0;
const entry = (over: Partial<CashEntry>): CashEntry => ({
  id: 'e' + ++n, accountId: 'a1', date: '2026-12-01', kind: 'in', amount: 0, title: 'x', note: '',
  source: 'manual', createdByUid: 'u', createdByName: 'Test', createdAt: null, ...over,
});

test('balance adds money in and subtracts money out', () => {
  const a = acct({ openingBalance: 1000 });
  const es = [entry({ amount: 500 }), entry({ kind: 'out', amount: 200 }), entry({ accountId: 'other', amount: 9999 })];
  assert.equal(accountBalance(a, es), 1300);
});

test('cash and bank cannot go below zero, OD cannot pass its limit', () => {
  assert.match(balanceProblem(acct({}), -1), /below zero/);
  assert.equal(balanceProblem(acct({}), 0), '');
  const od = acct({ id: 'od', type: 'od', creditLimit: 1000000 });
  assert.equal(balanceProblem(od, -1000000), '');
  assert.match(balanceProblem(od, -1000001), /limit/);
});

test('checkAccounts looks at every account touched', () => {
  const a = acct({ openingBalance: 100 });
  assert.equal(checkAccounts([a], [entry({ kind: 'out', amount: 100 })], ['a1']), '');
  assert.match(checkAccounts([a], [entry({ kind: 'out', amount: 101 })], ['a1']), /below zero/);
});

test('statement keeps a running balance and carries earlier months forward', () => {
  const a = acct({ openingBalance: 100 });
  const es = [
    entry({ date: '2026-11-20', amount: 50 }),
    entry({ date: '2026-12-02', amount: 10 }),
    entry({ date: '2026-12-05', kind: 'out', amount: 30 }),
  ];
  const s = buildStatement(a, es, '2026-12');
  assert.equal(s.openingBalance, 150);
  assert.deepEqual(s.rows.map((r) => r.balance), [160, 130]);
  assert.equal(s.totalIn, 10);
  assert.equal(s.totalOut, 30);
  assert.equal(s.closingBalance, 130);
});

test('interest period runs from the day after the interest day to the next interest day', () => {
  const od = acct({ type: 'od', interestDay: 1 });
  assert.deepEqual(interestPeriod(od, '2026-11'), { start: '2026-11-02', end: '2026-12-01' });
  assert.deepEqual(interestPeriod(od, '2026-12'), { start: '2026-12-02', end: '2027-01-01' });
});

test('interest = daily closing balance x rate / 365, rounded to rupees', () => {
  const od = acct({ type: 'od', openingBalance: -100000, creditLimit: 500000, interestRate: 10, interestDay: 1 });
  // Nov 2..Dec 1 = 30 days at -1,00,000
  assert.deepEqual(calculateOdInterest(od, [], '2026-11', '2026-12-31'), { amount: 822, days: 30 });
});

test('interest is not charged on the interest posted on the last day', () => {
  const od = acct({ type: 'od', openingBalance: -100000, creditLimit: 500000, interestRate: 10, interestDay: 1 });
  const posted = entry({ accountId: 'a1', date: '2026-12-01', kind: 'out', amount: 822, source: 'interest', interestMonth: '2026-11' });
  assert.equal(calculateOdInterest(od, [posted], '2026-11', '2026-12-31').amount, 822);
});

test('only days up to today are counted', () => {
  const od = acct({ type: 'od', openingBalance: -100000, creditLimit: 500000, interestRate: 10, interestDay: 1 });
  assert.equal(calculateOdInterest(od, [], '2026-11', '2026-11-11').days, 10);
});

test('mismatch warning: none within Rs 1, shown above it', () => {
  const od = acct({ type: 'od', openingBalance: -100000, creditLimit: 500000, interestRate: 10, interestDay: 1 });
  const ok = entry({ date: '2026-12-01', kind: 'out', amount: 823, source: 'interest', interestMonth: '2026-11' });
  assert.equal(interestMismatch(od, [ok], ok, '2026-12-31'), null);
  const bad = entry({ date: '2026-12-01', kind: 'out', amount: 3822, source: 'interest', interestMonth: '2026-11' });
  const m = interestMismatch(od, [bad], bad, '2026-12-31');
  assert.equal(m?.calculated, 822);
  assert.equal(m?.difference, 3000);
});

// Real Kotak OD statement (7 Jun - 7 Dec 2026): [date, change in balance, is the bank's interest charge]
const KOTAK: [string, number, number][] = [
  ['2026-06-12', 200000.0, 0],
  ['2026-06-13', -200000.0, 0],
  ['2026-07-01', -300000.0, 0],
  ['2026-07-01', -14282.0, 1],
  ['2026-07-03', -360747.0, 0],
  ['2026-07-03', 1500000.0, 0],
  ['2026-07-03', -500000.0, 0],
  ['2026-07-04', -375000.0, 0],
  ['2026-07-05', -46770.0, 0],
  ['2026-07-06', 148000.0, 0],
  ['2026-07-07', -300000.0, 0],
  ['2026-07-15', 6500.0, 0],
  ['2026-07-17', -141550.0, 0],
  ['2026-07-17', 200000.0, 0],
  ['2026-07-21', -86999.0, 0],
  ['2026-07-22', 531731.0, 0],
  ['2026-07-22', -100.0, 0],
  ['2026-07-23', -500000.0, 0],
  ['2026-08-01', -16096.0, 1],
  ['2026-08-06', -73150.0, 0],
  ['2026-08-06', 510447.86, 0],
  ['2026-08-07', 20200.0, 0],
  ['2026-08-08', 16794.0, 0],
  ['2026-08-11', -100000.0, 0],
  ['2026-08-15', 9202.93, 0],
  ['2026-08-15', -200000.0, 0],
  ['2026-08-16', -500000.0, 0],
  ['2026-08-17', -500000.0, 0],
  ['2026-08-19', -266000.0, 0],
  ['2026-08-19', -266000.0, 0],
  ['2026-08-20', 500000.0, 0],
  ['2026-08-21', 53589.0, 0],
  ['2026-08-24', -500000.0, 0],
  ['2026-08-27', -85320.0, 0],
  ['2026-09-01', -20082.0, 1],
  ['2026-09-03', 6800.0, 0],
  ['2026-09-07', -68120.0, 0],
  ['2026-09-10', 12815.0, 0],
  ['2026-09-11', 10000.0, 0],
  ['2026-09-14', -74600.0, 0],
  ['2026-09-15', 5100.0, 0],
  ['2026-09-16', -100000.0, 0],
  ['2026-09-22', 78560.0, 0],
  ['2026-09-30', 160069.28, 0],
  ['2026-10-01', -26632.0, 1],
  ['2026-10-07', -72530.0, 0],
  ['2026-10-07', -20975.0, 0],
  ['2026-10-07', 17500.0, 0],
  ['2026-10-07', -200000.0, 0],
  ['2026-10-08', -3375.0, 0],
  ['2026-10-08', -400.0, 0],
  ['2026-10-10', 200000.0, 0],
  ['2026-10-10', -500000.0, 0],
  ['2026-10-13', 18000.0, 0],
  ['2026-10-23', 49387.0, 0],
  ['2026-10-28', -100000.0, 0],
  ['2026-10-30', 306037.0, 0],
  ['2026-11-01', -29856.0, 1],
  ['2026-11-02', 7410.0, 0],
  ['2026-11-02', -31256.0, 0],
  ['2026-11-05', 190150.0, 0],
  ['2026-11-05', -74330.0, 0],
  ['2026-11-20', 22600.0, 0],
  ['2026-11-20', -2730.0, 0],
  ['2026-11-23', -210.0, 0],
  ['2026-12-01', -27705.0, 1],
  ['2026-12-07', -35980.0, 0],
];

test('matches the real bank statement: 8.6% p.a., closing balance, 365 days', () => {
  const od = acct({ id: 'kotak', type: 'od', openingBalance: -2019899, creditLimit: 5000000, interestRate: 8.6, interestDay: 1 });
  const entries = KOTAK.map(([date, delta, isInt], i) =>
    entry({
      id: 'k' + i, accountId: 'kotak', date, kind: delta >= 0 ? 'in' : 'out', amount: Math.abs(delta),
      title: isInt ? 'Interest' : 'x', source: isInt ? 'interest' : 'manual',
    })
  );
  // interest posted on 1 Aug..1 Dec for the periods starting in Jul..Nov (July's first days predate the statement)
  const bank: Record<string, number> = { '2026-07': 16096, '2026-08': 20082, '2026-09': 26632, '2026-10': 29856, '2026-11': 27705 };
  for (const [month, charged] of Object.entries(bank)) {
    const calc = calculateOdInterest(od, entries, month, '2026-12-08').amount;
    assert.ok(Math.abs(calc - charged) <= 1, `${month}: app ${calc} vs bank ${charged}`);
  }
});

const mkSale = (over: Partial<Sale>): Sale => ({
  id: 's1',
  invoiceNumber: 'INV-001',
  customer: { name: 'Abdul bhai', phone: '9876543210' },
  status: 'confirmed',
  paymentStatus: 'unpaid',
  returnStatus: 'none',
  returnedQty: {},
  lines: [],
  subtotal: 23100,
  gstTotal: 0,
  grandTotal: 23100,
  payments: [],
  refunds: [],
  amountPaid: 0,
  refundedTotal: 0,
  returnsTotal: 0,
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
  createdBy: 'u1',
  createdByName: 'Test',
  ...over,
});

const mkAdv = (over: Partial<CustomerAdvance>): CustomerAdvance => ({
  id: 'adv1',
  partyKey: 'phone:9876543210',
  partyName: 'Abdul bhai',
  partyPhone: '9876543210',
  amount: 26900,
  remaining: 26900,
  date: '2026-12-01',
  mode: 'cash',
  uses: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  createdBy: 'u1',
  createdByName: 'Test',
  ...over,
});

const mkPurchase = (over: Partial<Purchase>): Purchase => ({
  id: 'po1',
  poNumber: 'PO-001',
  supplier: { name: 'Raza Traders', phone: '9123456789' },
  status: 'received',
  paymentStatus: 'unpaid',
  returnStatus: 'none',
  receivedQty: {},
  returnedQty: {},
  lines: [],
  subtotal: 15000,
  gstTotal: 0,
  grandTotal: 15000,
  receipts: [],
  payments: [],
  refunds: [],
  amountPaid: 0,
  refundedTotal: 0,
  returnsTotal: 0,
  createdAt: '2026-11-25T10:00:00.000Z',
  updatedAt: '2026-11-25T10:00:00.000Z',
  createdBy: 'u1',
  createdByName: 'Test',
  ...over,
});

test('customer khata merges bill payment + advance sharing groupId into one row and keeps exact balance', () => {
  const gid = 'grp-line-1';
  const sale = mkSale({
    grandTotal: 23100,
    amountPaid: 23100,
    paymentStatus: 'paid',
    payments: [
      { id: 'p1', amount: 23100, date: '2026-12-01', mode: 'cash', groupId: gid, recordedBy: 'u1', recordedAt: '2026-12-01T10:00:00.000Z' },
    ],
  });
  const adv = mkAdv({ id: 'adv1', amount: 26900, remaining: 26900, groupId: gid });
  // Also include a standalone advance without groupId so ungrouped entries stay separate
  const standalone = mkAdv({ id: 'adv2', amount: 1000, remaining: 1000, date: '2026-12-02' });

  const [acc] = buildCustomerAccounts([sale], [], [adv, standalone]);
  assert.equal(acc.totalPaid, 51000);
  assert.equal(acc.advanceRemaining, 27900);
  assert.equal(acc.balanceDue, -27900);

  const payRows = acc.khataRows.filter((r) => r.kind === 'payment');
  assert.equal(payRows.length, 1);
  assert.equal(payRows[0].detail, 'Payment · Cash');
  assert.equal(payRows[0].paidAmount, 50000);
  assert.equal(payRows[0].paymentGroup?.length, 1);
  assert.equal(payRows[0].paymentAdvance?.id, 'adv1');
  assert.equal(payRows[0].balanceAfter, -26900);
  assert.equal(acc.khataRows.at(-1)?.balanceAfter, -27900);
});

test('findLinkedPayment resolves customer, supplier, staff, driver by linkId and fallback safely', () => {
  const gid = 'g-cust-1';
  const sale = mkSale({
    payments: [{ id: 'p1', amount: 23100, date: '2026-12-01', mode: 'cash', groupId: gid, recordedBy: 'u1', recordedAt: '2026-12-01T10:00:00.000Z' }],
  });
  const adv = mkAdv({ id: 'adv1', amount: 26900, remaining: 26900, groupId: gid });
  const custLink = findLinkedPayment(
    entry({ source: 'payment', linkType: 'customer_payment', linkId: gid, amount: 50000, title: 'Abdul bhai', date: '2026-12-01' }),
    { sales: [sale], customerAdvances: [adv] }
  );
  assert.equal(custLink?.kind, 'customer');
  assert.equal(custLink?.parts, 2);
  assert.equal(custLink?.covered, 50000);
  assert.equal(custLink?.canChangeDate, true);
  assert.equal(custLink?.canChangeAmount, false);
  assert.equal(custLink?.canDelete, true);

  // Single-part supplier link -> canChangeAmount is true
  const sgid = 'g-sup-1';
  const po = mkPurchase({
    payments: [{ id: 'pp1', amount: 15000, date: '2026-12-03', mode: 'bank', groupId: sgid, recordedBy: 'u1', recordedAt: '2026-12-03T10:00:00.000Z' }],
  });
  const supLink = findLinkedPayment(
    entry({ kind: 'out', source: 'payment', linkType: 'supplier_payment', linkId: sgid, amount: 15000, title: 'Raza Traders', date: '2026-12-03' }),
    { purchases: [po] }
  );
  assert.equal(supLink?.kind, 'supplier');
  assert.equal(supLink?.parts, 1);
  assert.equal(supLink?.canChangeAmount, true);

  // Staff and driver links
  const staffEntry: StaffLinkedEntry = { id: 'st1', staffId: 's-1', kind: 'payment', date: '2026-12-04', amount: 4000, mode: 'cash' };
  const staffLink = findLinkedPayment(
    entry({ kind: 'out', source: 'payment', linkType: 'staff_payment', linkId: 'st1', amount: 4000, title: 'Ramesh', date: '2026-12-04' }),
    { staffEntries: [staffEntry] }
  );
  assert.equal(staffLink?.kind, 'staff');
  assert.equal(staffLink?.canChangeAmount, true);
  assert.equal(staffLink?.canDelete, true);

  const driverPay: DriverPayment = {
    id: 'dp1', driverUid: 'd-1', driverName: 'Salim', type: 'payment', amount: 2500, mode: 'cash', date: '2026-12-05', month: '2026-12', createdByUid: 'u1', createdByName: 'Test', createdAt: '2026-12-05T10:00:00.000Z',
  };
  const drvLink = findLinkedPayment(
    entry({ kind: 'out', source: 'payment', linkType: 'driver_payment', linkId: 'dp1', amount: 2500, title: 'Salim', date: '2026-12-05' }),
    { driverPayments: [driverPay] }
  );
  assert.equal(drvLink?.kind, 'driver');
  assert.equal(drvLink?.canChangeAmount, true);

  // Fallback with 1 unambiguous customer match works; 2 ambiguous matches return null
  const legacySale = mkSale({
    id: 's-legacy',
    payments: [{ id: 'p-leg', amount: 5000, date: '2026-12-06', mode: 'cash', recordedBy: 'u1', recordedAt: '2026-12-06T10:00:00.000Z' }],
  });
  const fbOne = findLinkedPayment(
    entry({ source: 'payment', linkType: 'customer_payment', linkId: 'missing-id', amount: 5000, title: '  abdul  BHAI ', date: '2026-12-06' }),
    { sales: [legacySale] }
  );
  assert.equal(fbOne?.parts, 1);
  assert.equal(fbOne?.canChangeAmount, true);

  const dupSale = mkSale({
    id: 's-dup',
    payments: [{ id: 'p-dup', amount: 5000, date: '2026-12-06', mode: 'upi', recordedBy: 'u1', recordedAt: '2026-12-06T10:00:00.000Z' }],
  });
  const fbAmbig = findLinkedPayment(
    entry({ source: 'payment', linkType: 'customer_payment', linkId: 'missing-id', amount: 5000, title: 'Abdul bhai', date: '2026-12-06' }),
    { sales: [legacySale, dupSale] }
  );
  assert.equal(fbAmbig, null);
});
