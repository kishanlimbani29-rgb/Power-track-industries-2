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
import type { CashAccount, CashEntry, CustomerAdvance, DriverPayment, Purchase, Sale, SalesReturn } from '../src/types/inventory';
import { buildCustomerAccounts } from '../src/components/trade/customerKhata';
import { findLinkedPayment, StaffLinkedEntry } from '../src/components/cashbank/paymentLinkMatch';
import {
  checkCustomerGroupAmountEditable,
  planCustomerGroupReallocation,
} from '../src/utils/customerPaymentRealloc';
import {
  buildCombinedLedgerRows,
  combinedStatementPdf,
  customerStatementPdf,
  defaultStatementRange,
  formatDmyShort,
  statementQuickRanges,
  supplierStatementPdf,
} from '../src/utils/tradeDocuments';
import { textWidth } from '../src/utils/tradePdf';
import { planOpeningBalanceAdvanceFixes } from '../src/utils/openingBalanceFix';
import { buildSupplierStatementRows, buildSupplierSummaries } from '../src/components/trade/supplierKhata';
import {
  buildUnifiedParties,
  computeLegacyMatchedLinks,
  findMatchingUnifiedParty,
  formatUnifiedPartyBalance,
  getVisiblePartySummary,
  personNameKey,
  searchAndOrderUnifiedParties,
} from '../src/components/trade/partyDirectory';
import { prepareCombinedStatementData } from '../src/components/trade/combinedStatement';
import { formatINR } from '../src/utils/tradeMath';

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
  assert.equal(payRows[0].detail, 'Cash Account');
  assert.equal(payRows[0].subDetail, undefined);
  assert.equal(payRows[0].paidAmount, 50000);
  assert.equal(payRows[0].paymentGroup?.length, 1);
  assert.equal(payRows[0].paymentAdvance?.id, 'adv1');
  assert.equal(payRows[0].balanceAfter, -26900);
  assert.equal(acc.khataRows.at(-1)?.balanceAfter, -27900);
});

test('findLinkedPayment resolves customer, supplier, staff, driver by linkId and fallback safely', () => {
  const gid = 'g-cust-1';
  const sale = mkSale({
    amountPaid: 23100,
    paymentStatus: 'paid',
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
  assert.equal(custLink?.canChangeAmount, true);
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

test('Rule A: duplicate Cash & Bank entries matching same payment are never fallback-linked', () => {
  const legacySale = mkSale({
    id: 's-fb-1',
    payments: [{ id: 'p-fb-1', amount: 12000, date: '2026-12-06', mode: 'cash', recordedBy: 'u1', recordedAt: '2026-12-06T10:00:00.000Z' }],
  });
  const e1 = entry({ id: 'cb1', source: 'payment', kind: 'in', amount: 12000, title: 'Abdul bhai', date: '2026-12-06' });
  const e2 = entry({ id: 'cb2', source: 'payment', kind: 'in', amount: 12000, title: '  abdul   bhai ', date: '2026-12-06' });

  // Two matching Cash & Bank entries -> neither is treated as linked
  assert.equal(
    findLinkedPayment(e1, { sales: [legacySale], cashEntries: [e1, e2] }),
    null
  );
  assert.equal(
    findLinkedPayment(e2, { sales: [legacySale], cashEntries: [e1, e2] }),
    null
  );

  // When only one Cash & Bank entry exists and matches one payment -> linked
  const single = findLinkedPayment(e1, { sales: [legacySale], cashEntries: [e1] });
  assert.equal(single?.kind, 'customer');
  assert.equal(single?.parts, 1);
  assert.equal(single?.canChangeAmount, true);

  // Same duplicate safety rule for supplier payments
  const legacyPo = mkPurchase({
    id: 'po-fb-1',
    payments: [{ id: 'pp-fb-1', amount: 9000, date: '2026-12-06', mode: 'bank', recordedBy: 'u1', recordedAt: '2026-12-06T10:00:00.000Z' }],
  });
  const se1 = entry({ id: 'cb-s1', source: 'payment', kind: 'out', amount: 9000, title: 'Raza Traders', date: '2026-12-06' });
  const se2 = entry({ id: 'cb-s2', source: 'payment', kind: 'out', amount: 9000, title: 'raza traders', date: '2026-12-06' });
  assert.equal(findLinkedPayment(se1, { purchases: [legacyPo], cashEntries: [se1, se2] }), null);
  assert.equal(findLinkedPayment(se2, { purchases: [legacyPo], cashEntries: [se1, se2] }), null);
  assert.equal(findLinkedPayment(se1, { purchases: [legacyPo], cashEntries: [se1] })?.kind, 'supplier');
});

function applyPlan(
  sales: Sale[],
  advances: CustomerAdvance[],
  plan: ReturnType<typeof planCustomerGroupReallocation>
): { sales: Sale[]; advances: CustomerAdvance[] } {
  const nextSales = sales.map((s) => {
    const upd = plan.saleUpdates.find((u) => u.saleId === s.id);
    return upd
      ? {
          ...s,
          payments: upd.payments,
          amountPaid: upd.amountPaid,
          paymentStatus: upd.paymentStatus,
          updatedAt: upd.updatedAt,
        }
      : s;
  });
  let nextAdvances = [...advances];
  if (plan.advanceOp?.type === 'create') {
    nextAdvances.push(plan.advanceOp.advance);
  } else if (plan.advanceOp?.type === 'update') {
    const op = plan.advanceOp;
    nextAdvances = nextAdvances.map((a) =>
      a.id === op.advanceId
        ? { ...a, amount: op.amount, remaining: op.remaining, mode: op.mode, date: op.date, note: op.note, groupId: op.groupId }
        : a
    );
  } else if (plan.advanceOp?.type === 'delete') {
    const delId = plan.advanceOp.advanceId;
    nextAdvances = nextAdvances.filter((a) => a.id !== delId);
  }
  return { sales: nextSales, advances: nextAdvances };
}

test('Rule B: multi-part customer payment reallocation (increase, decrease, below advance) preserves exact balance', () => {
  const gid = 'grp-multi-1';
  const recAt = '2026-12-01T10:00:00.000Z';
  const s1 = mkSale({
    id: 's1',
    invoiceNumber: 'INV-001',
    grandTotal: 10000,
    amountPaid: 10000,
    paymentStatus: 'paid',
    createdAt: '2026-11-10T10:00:00.000Z',
    updatedAt: recAt,
    payments: [{ id: 'p1', amount: 10000, date: '2026-12-01', mode: 'cash', groupId: gid, recordedBy: 'u1', recordedAt: recAt }],
  });
  const s2 = mkSale({
    id: 's2',
    invoiceNumber: 'INV-002',
    grandTotal: 13100,
    amountPaid: 13100,
    paymentStatus: 'paid',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: recAt,
    payments: [{ id: 'p2', amount: 13100, date: '2026-12-01', mode: 'cash', groupId: gid, recordedBy: 'u1', recordedAt: recAt }],
  });
  // Newer unpaid bill added after the payment
  const s3 = mkSale({
    id: 's3',
    invoiceNumber: 'INV-003',
    grandTotal: 8000,
    amountPaid: 0,
    paymentStatus: 'unpaid',
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    payments: [],
  });
  const adv = mkAdv({ id: 'adv1', amount: 26900, remaining: 26900, date: '2026-12-01', groupId: gid });
  const oldTotal = 50000;
  const oldBal = buildCustomerAccounts([s1, s2, s3], [], [adv])[0].balanceDue;
  assert.equal(oldBal, -18900); // +8000 (INV-003) - 26900 advance

  // 1) Increase 50,000 -> 65,000: clears INV-003 (8,000) + leaves 33,900 advance
  const incPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [
      { saleId: 's1', paymentId: 'p1' },
      { saleId: 's2', paymentId: 'p2' },
    ],
    oldAdvance: adv,
    salesById: new Map([['s1', s1], ['s2', s2], ['s3', s3]]),
    customer: { key: 'phone:9876543210', name: 'Abdul bhai', phone: '9876543210' },
    newAmount: 65000,
    date: '2026-12-01',
    mode: 'cash',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-05T10:00:00.000Z',
  });
  const incState = applyPlan([s1, s2, s3], [adv], incPlan);
  const incAcc = buildCustomerAccounts(incState.sales, [], incState.advances)[0];
  assert.equal(incAcc.balanceDue, oldBal + oldTotal - 65000);
  assert.equal(incState.sales.find((s) => s.id === 's3')?.paymentStatus, 'paid');
  assert.equal(incState.advances[0].amount, 33900);
  assert.equal(incAcc.khataRows.filter((r) => r.kind === 'payment').length, 1);

  // 2) Decrease 50,000 -> 35,000 (still above bills): shrinks advance 26,900 -> 11,900
  const decAdvPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [
      { saleId: 's1', paymentId: 'p1' },
      { saleId: 's2', paymentId: 'p2' },
    ],
    oldAdvance: adv,
    salesById: new Map([['s1', s1], ['s2', s2], ['s3', s3]]),
    customer: { key: 'phone:9876543210', name: 'Abdul bhai', phone: '9876543210' },
    newAmount: 35000,
    date: '2026-12-01',
    mode: 'cash',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-05T10:00:00.000Z',
  });
  const decAdvState = applyPlan([s1, s2, s3], [adv], decAdvPlan);
  const decAdvAcc = buildCustomerAccounts(decAdvState.sales, [], decAdvState.advances)[0];
  assert.equal(decAdvAcc.balanceDue, oldBal + oldTotal - 35000);
  assert.equal(decAdvState.advances[0].amount, 3900); // s1(10k)+s2(13.1k)+s3(8k)=31.1k paid, 3.9k adv left

  // 3) Decrease below advance: 50,000 -> 15,000 deletes advance, keeps s1 paid (10k), reduces newest bill payment s2 (5k)
  const decBelowPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [
      { saleId: 's1', paymentId: 'p1' },
      { saleId: 's2', paymentId: 'p2' },
    ],
    oldAdvance: adv,
    salesById: new Map([['s1', s1], ['s2', s2], ['s3', s3]]),
    customer: { key: 'phone:9876543210', name: 'Abdul bhai', phone: '9876543210' },
    newAmount: 15000,
    date: '2026-12-01',
    mode: 'cash',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-05T10:00:00.000Z',
  });
  assert.equal(decBelowPlan.advanceOp?.type, 'delete');
  const decBelowState = applyPlan([s1, s2, s3], [adv], decBelowPlan);
  const decBelowAcc = buildCustomerAccounts(decBelowState.sales, [], decBelowState.advances)[0];
  assert.equal(decBelowAcc.balanceDue, oldBal + oldTotal - 15000);
  assert.equal(decBelowState.advances.length, 0);
  assert.equal(decBelowState.sales.find((s) => s.id === 's1')?.amountPaid, 10000);
  assert.equal(decBelowState.sales.find((s) => s.id === 's2')?.amountPaid, 5000);
  assert.equal(decBelowState.sales.find((s) => s.id === 's2')?.paymentStatus, 'partly_paid');
  assert.equal(decBelowState.sales.find((s) => s.id === 's3')?.amountPaid, 0);
});

test('Rule B: blocks amount edit with specific reason if settled/changed after payment, while allowing date/note edits and subsequent edits', () => {
  const recAt = '2026-12-01T10:00:00.000Z';
  const pay: Sale['payments'][number] = {
    id: 'p1',
    amount: 23100,
    date: '2026-12-01',
    mode: 'cash',
    groupId: 'gid-1',
    recordedBy: 'u1',
    recordedAt: recAt,
  };
  const adv = mkAdv({ id: 'adv1', amount: 26900, remaining: 26900, groupId: 'gid-1' });

  // Clean bill (updatedAt == recordedAt) -> editable
  const cleanSale = mkSale({ id: 's1', amountPaid: 23100, paymentStatus: 'paid', updatedAt: recAt, payments: [pay] });
  assert.equal(
    checkCustomerGroupAmountEditable({ salePayments: [{ sale: cleanSale, payment: pay }], advances: [adv] }).editable,
    true
  );

  // Settled bill edited after payment (sale.updatedAt > recordedAt) -> blocked with specific bill + edit date
  const editedBill = mkSale({ id: 's1', amountPaid: 23100, paymentStatus: 'paid', updatedAt: '2026-12-02T09:00:00.000Z', payments: [pay] });
  const editedRes = checkCustomerGroupAmountEditable({
    salePayments: [{ sale: editedBill, payment: pay }],
    advances: [adv],
  });
  assert.equal(editedRes.editable, false);
  assert.match(editedRes.reason || '', /Bill INV-001/);
  assert.match(editedRes.reason || '', /edited \(02-12-26\)/);

  // Changing amount throws the specific reason, while date-only change succeeds
  assert.throws(
    () =>
      planCustomerGroupReallocation({
        oldSalePaymentRefs: [{ saleId: 's1', paymentId: 'p1' }],
        oldAdvance: adv,
        salesById: new Map([['s1', editedBill]]),
        customer: { key: 'phone:9876543210', name: 'Abdul bhai' },
        newAmount: 55000,
        date: '2026-12-02',
        mode: 'cash',
        actorUid: 'u1',
        actorName: 'Test',
        now: '2026-12-05T10:00:00.000Z',
      }),
    /Bill INV-001 was edited \(02-12-26\)/
  );

  const dateOnly = planCustomerGroupReallocation({
    oldSalePaymentRefs: [{ saleId: 's1', paymentId: 'p1' }],
    oldAdvance: adv,
    salesById: new Map([['s1', editedBill]]),
    customer: { key: 'phone:9876543210', name: 'Abdul bhai' },
    newAmount: 50000,
    date: '2026-12-02',
    mode: 'upi',
    note: 'Updated date',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-05T10:00:00.000Z',
  });
  assert.equal(dateOnly.amountChanged, false);
  assert.equal(dateOnly.saleUpdates[0].payments[0].date, '2026-12-02');

  // After a payment metadata edit, payment.editedAt keeps pace with sale.updatedAt so amount remains editable
  const touchedPay = { ...pay, editedAt: '2026-12-04T12:00:00.000Z' };
  const touchedSale = mkSale({ id: 's1', amountPaid: 23100, paymentStatus: 'paid', updatedAt: '2026-12-04T12:00:00.000Z', payments: [touchedPay] });
  assert.equal(
    checkCustomerGroupAmountEditable({ salePayments: [{ sale: touchedSale, payment: touchedPay }], advances: [adv] }).editable,
    true
  );

  // Another payment after this payment settling the bill -> blocked naming bill + settling payment
  const payLaterSale = mkSale({
    id: 's1',
    grandTotal: 23200,
    amountPaid: 23200,
    paymentStatus: 'paid',
    updatedAt: recAt,
    payments: [
      pay,
      { id: 'p-later', amount: 100, date: '2026-12-02', mode: 'cash', recordedBy: 'u1', recordedAt: '2026-12-02T10:00:00.000Z' },
    ],
  });
  const payLaterRes = checkCustomerGroupAmountEditable({
    salePayments: [{ sale: payLaterSale, payment: pay }],
    advances: [],
  });
  assert.equal(payLaterRes.editable, false);
  assert.match(payLaterRes.reason || '', /Bill INV-001/);
  assert.match(payLaterRes.reason || '', /100 payment \(02-12-26\)/);

  // Another payment after this payment when bill is STILL partly paid -> allowed
  const stillPartPaid = mkSale({
    id: 's1',
    grandTotal: 30000,
    amountPaid: 25100,
    paymentStatus: 'partly_paid',
    updatedAt: '2026-12-02T10:00:00.000Z',
    payments: [
      pay,
      { id: 'p-later', amount: 2000, date: '2026-12-02', mode: 'cash', recordedBy: 'u1', recordedAt: '2026-12-02T10:00:00.000Z' },
    ],
  });
  assert.equal(
    checkCustomerGroupAmountEditable({ salePayments: [{ sale: stillPartPaid, payment: pay }], advances: [] }).editable,
    true
  );

  // Refund after this payment -> blocked naming bill + refund
  const refundSale = mkSale({
    id: 's1',
    amountPaid: 23100,
    updatedAt: recAt,
    refundedTotal: 500,
    refunds: [{ id: 'rf1', amount: 500, date: '2026-12-02', mode: 'cash', recordedBy: 'u1', recordedAt: '2026-12-02T12:00:00.000Z' }],
    payments: [pay],
  });
  const refundRes = checkCustomerGroupAmountEditable({ salePayments: [{ sale: refundSale, payment: pay }], advances: [] });
  assert.equal(refundRes.editable, false);
  assert.match(refundRes.reason || '', /Bill INV-001/);
  assert.match(refundRes.reason || '', /refund \(02-12-26\)/);

  // Partially used advance cannot be reduced below what was already used on another bill
  const usedAdv = mkAdv({
    id: 'adv-used',
    amount: 26900,
    remaining: 16900,
    groupId: 'gid-1',
    uses: [{ saleId: 's-other', invoiceNumber: 'INV-009', amount: 10000, date: '2026-12-02' }],
  });
  assert.throws(
    () =>
      planCustomerGroupReallocation({
        oldSalePaymentRefs: [{ saleId: 's1', paymentId: 'p1' }],
        oldAdvance: usedAdv,
        salesById: new Map([['s1', cleanSale]]),
        customer: { key: 'phone:9876543210', name: 'Abdul bhai' },
        newAmount: 30000, // 23100 to s1 + 6900 advance < 10000 already used
        date: '2026-12-01',
        mode: 'cash',
        actorUid: 'u1',
        actorName: 'Test',
        now: '2026-12-05T10:00:00.000Z',
      }),
    /already used on INV-009/
  );
});

test('amount edit lock: return dated before payment allows edit; return dated after blocks with bill and return reason', () => {
  const pay: Sale['payments'][number] = {
    id: 'p-abdul',
    amount: 3500,
    date: '2026-12-01',
    mode: 'bank',
    groupId: 'gid-abdul',
    recordedBy: 'u1',
    recordedAt: '2026-12-01T11:00:00.000Z',
  };
  const bill1195 = mkSale({
    id: 's-1195',
    invoiceNumber: 'INV-2026-0095',
    notes: 'Memo / Bill No: 1195 • Bill Date: 2026-11-20',
    grandTotal: 10000,
    returnsTotal: 1379,
    amountPaid: 3500,
    paymentStatus: 'partly_paid',
    createdAt: '2026-11-20T10:00:00.000Z',
    // Even if backdated return was entered later (updating sale.updatedAt after payment)
    updatedAt: '2026-12-04T09:00:00.000Z',
    payments: [pay],
  });

  // 1. Return dated BEFORE the payment (22-11-26 < 01-12-26) -> MUST ALLOW
  const retBefore: SalesReturn = {
    id: 'sr-before',
    returnNumber: 'SR-001',
    returnNo: '12',
    saleId: 's-1195',
    invoiceNumber: 'INV-2026-0095',
    customerName: 'Abdul bhai',
    lines: [],
    total: 1379,
    reason: 'Returned',
    condition: 'good',
    date: '2026-11-22',
    createdBy: 'u1',
    createdAt: '2026-12-04T09:00:00.000Z',
  };
  const beforeRes = checkCustomerGroupAmountEditable({
    salePayments: [{ sale: bill1195, payment: pay }],
    advances: [],
    salesReturns: [retBefore],
  });
  assert.equal(beforeRes.editable, true);

  // 2. Return dated AFTER the payment (03-12-26 > 01-12-26) -> MUST BLOCK naming bill + return + date
  const retAfter: SalesReturn = {
    id: 'sr-after',
    returnNumber: 'SR-002',
    returnNo: '15',
    saleId: 's-1195',
    invoiceNumber: 'INV-2026-0095',
    customerName: 'Abdul bhai',
    lines: [],
    total: 1379,
    reason: 'Damaged',
    condition: 'damaged',
    date: '2026-12-03',
    createdBy: 'u1',
    createdAt: '2026-12-03T11:00:00.000Z',
  };
  const afterRes = checkCustomerGroupAmountEditable({
    salePayments: [{ sale: bill1195, payment: pay }],
    advances: [],
    salesReturns: [retAfter],
  });
  assert.equal(afterRes.editable, false);
  assert.match(afterRes.reason || '', /Bill #1195/);
  assert.match(afterRes.reason || '', /return #15 \(03-12-26\)/);
});

test('single-part payment increase and decrease both succeed and keep exact party balance', () => {
  const pay: Sale['payments'][number] = {
    id: 'p-single',
    amount: 3500,
    date: '2026-12-01',
    mode: 'bank',
    groupId: 'gid-single',
    recordedBy: 'u1',
    recordedAt: '2026-12-01T11:00:00.000Z',
  };
  const retBefore: SalesReturn = {
    id: 'sr-prior',
    returnNumber: 'SR-010',
    saleId: 's-single',
    invoiceNumber: 'INV-2026-0095',
    customerName: 'Abdul bhai',
    lines: [],
    total: 1500,
    reason: 'Good',
    condition: 'good',
    date: '2026-11-22',
    createdBy: 'u1',
    createdAt: '2026-11-22T12:00:00.000Z',
  };
  const bill = mkSale({
    id: 's-single',
    invoiceNumber: 'INV-2026-0095',
    notes: 'Memo / Bill No: 1195 • Bill Date: 2026-11-20',
    grandTotal: 10000,
    returnsTotal: 1500,
    amountPaid: 3500,
    paymentStatus: 'partly_paid',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-12-01T11:00:00.000Z',
    payments: [pay],
  });
  // Net bill = 8,500; paid = 3,500 -> balance due = 5,000
  const oldBal = buildCustomerAccounts([bill], [retBefore], [])[0].balanceDue;
  assert.equal(oldBal, 5000);

  // Increase 3,500 -> 5,200 on the same single bill
  const incPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [{ saleId: 's-single', paymentId: 'p-single' }],
    oldAdvance: null,
    salesById: new Map([['s-single', bill]]),
    salesReturns: [retBefore],
    customer: { key: 'phone:9876543210', name: 'Abdul bhai', phone: '9876543210' },
    newAmount: 5200,
    date: '2026-12-01',
    mode: 'bank',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-05T10:00:00.000Z',
  });
  const incState = applyPlan([bill], [], incPlan);
  assert.equal(incState.sales[0].amountPaid, 5200);
  assert.equal(incState.sales[0].paymentStatus, 'partly_paid');
  assert.equal(buildCustomerAccounts(incState.sales, [retBefore], incState.advances)[0].balanceDue, 3300);

  // Decrease 3,500 -> 2,000 on the same single bill
  const decPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [{ saleId: 's-single', paymentId: 'p-single' }],
    oldAdvance: null,
    salesById: new Map([['s-single', bill]]),
    salesReturns: [retBefore],
    customer: { key: 'phone:9876543210', name: 'Abdul bhai', phone: '9876543210' },
    newAmount: 2000,
    date: '2026-12-01',
    mode: 'bank',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-05T10:00:00.000Z',
  });
  const decState = applyPlan([bill], [], decPlan);
  assert.equal(decState.sales[0].amountPaid, 2000);
  assert.equal(decState.sales[0].paymentStatus, 'partly_paid');
  assert.equal(buildCustomerAccounts(decState.sales, [retBefore], decState.advances)[0].balanceDue, 6500);
});

test('Chamunda Kuwadava opening balance cleared first and PDF statement prints single-line Cash Account / CRct', async () => {
  const savedCust = {
    id: 'sc-chamunda',
    name: 'Chamunda Kuwadava',
    nameKey: 'chamunda kuwadava',
    phone: '9988776655',
    openingDue: 48141,
    createdAt: '2026-11-01T10:00:00.000Z',
  };
  const gid = 'grp-chamunda-1';
  const bill1244 = mkSale({
    id: 's-1244',
    invoiceNumber: 'INV-2026-0100',
    notes: 'Memo / Bill No: 1244 • Bill Date: 2026-12-05',
    customer: { name: 'Chamunda Kuwadava', phone: '9988776655' },
    grandTotal: 23100,
    amountPaid: 1859,
    paymentStatus: 'partly_paid',
    createdAt: '2026-12-05T10:00:00.000Z',
    payments: [
      {
        id: 'p-1244',
        amount: 1859,
        date: '2026-12-07',
        mode: 'cash',
        note: 'Cash collected',
        groupId: gid,
        recordedBy: 'u1',
        recordedAt: '2026-12-07T12:00:00.000Z',
      },
    ],
  });
  const openingPayAdv = mkAdv({
    id: 'adv-open-1',
    partyKey: 'phone:9988776655',
    partyName: 'Chamunda Kuwadava',
    partyPhone: '9988776655',
    amount: 48141,
    remaining: 0,
    forOpening: true,
    mode: 'cash',
    date: '2026-12-07',
    note: 'Cash collected',
    groupId: gid,
    createdAt: '2026-12-07T12:00:00.000Z',
  });

  const accounts = buildCustomerAccounts([bill1244], [], [openingPayAdv], [savedCust]);
  assert.equal(accounts.length, 1);
  const acc = accounts[0];
  assert.equal(acc.openingDue, 48141);
  assert.equal(acc.openingRemaining, 0);
  assert.equal(acc.advanceRemaining, 0);
  assert.equal(acc.invoicesDue, 21241);
  assert.equal(acc.balanceDue, 21241);
  assert.equal(acc.totalPaid, 50000);

  const payRows = acc.khataRows.filter((r) => r.kind === 'payment');
  assert.equal(payRows.length, 1);
  assert.equal(payRows[0].detail, 'Cash Account');
  assert.equal(payRows[0].subDetail, undefined);
  assert.equal(payRows[0].paidAmount, 50000);
  assert.equal(payRows[0].balanceAfter, 21241);
  assert.equal(payRows[0].paymentAdvances?.length, 1);

  const pdfBlob = customerStatementPdf({ customerName: acc.name, rows: acc.khataRows });
  const pdfText = await pdfBlob.text();
  assert.ok(pdfText.includes('(07/12/2026)'));
  assert.ok(pdfText.includes('(CRct)'));
  assert.ok(pdfText.includes('(Cash Account)'));
  assert.ok(pdfText.includes('(50,000.00)'));
  assert.ok(pdfText.includes('(21,241.00 DB)'));
  assert.equal(pdfText.includes('Against'), false);
  assert.equal(pdfText.includes('advance'), false);
  assert.equal(pdfText.includes('Cash collected'), false);
});

test('customer ledger and PDF statement map all non-cash modes to Bank Account (BRct) without subDetail', async () => {
  const s = mkSale({
    id: 's-modes',
    invoiceNumber: 'INV-2026-0200',
    notes: 'Memo / Bill No: 200 • Bill Date: 2026-12-01',
    customer: { name: 'Mode Party', phone: '9111111111' },
    grandTotal: 10000,
    amountPaid: 4000,
    paymentStatus: 'partly_paid',
    payments: [
      { id: 'pm-upi', amount: 1000, date: '2026-12-02', mode: 'upi', note: 'Kishan bank', recordedBy: 'u1', recordedAt: '2026-12-02T10:00:00.000Z' },
      { id: 'pm-chq', amount: 1000, date: '2026-12-03', mode: 'cheque', note: 'Chq 441', recordedBy: 'u1', recordedAt: '2026-12-03T10:00:00.000Z' },
      { id: 'pm-oth', amount: 1000, date: '2026-12-04', mode: 'other', note: 'NEFT', recordedBy: 'u1', recordedAt: '2026-12-04T10:00:00.000Z' },
      { id: 'pm-bnk', amount: 1000, date: '2026-12-05', mode: 'bank', note: 'IMPS', recordedBy: 'u1', recordedAt: '2026-12-05T10:00:00.000Z' },
    ],
  });
  const adv = mkAdv({
    id: 'adv-upi',
    partyKey: 'phone:9111111111',
    partyName: 'Mode Party',
    partyPhone: '9111111111',
    amount: 500,
    remaining: 500,
    mode: 'upi',
    date: '2026-12-06',
    note: 'Kishan bank',
  });

  const [acc] = buildCustomerAccounts([s], [], [adv]);
  const moneyRows = acc.khataRows.filter((r) => r.kind === 'payment' || r.kind === 'advance');
  assert.equal(moneyRows.length, 5);
  for (const r of moneyRows) {
    assert.equal(r.detail, 'Bank Account');
    assert.equal(r.subDetail, undefined);
  }

  const pdfText = await customerStatementPdf({ customerName: acc.name, rows: acc.khataRows }).text();
  assert.ok(pdfText.includes('(BRct)'));
  assert.ok(pdfText.includes('(Bank Account)'));
  assert.equal(pdfText.includes('Kishan bank'), false);
  assert.equal(pdfText.includes('(UPI)'), false);
  assert.equal(pdfText.includes('(Cheque)'), false);
  assert.equal(pdfText.includes('(Other)'), false);
  assert.equal(pdfText.includes('Against'), false);
  assert.equal(pdfText.includes('Advance'), false);
});

test('planCustomerGroupReallocation clears opening balance first on edit across increases and decreases', () => {
  const bill = mkSale({
    id: 's-open-bill',
    invoiceNumber: 'INV-2026-0100',
    customer: { name: 'Chamunda Kuwadava', phone: '9988776655' },
    grandTotal: 23100,
    amountPaid: 0,
    paymentStatus: 'unpaid',
    createdAt: '2026-12-05T10:00:00.000Z',
    payments: [],
  });
  const openAdv = mkAdv({
    id: 'adv-open',
    partyKey: 'phone:9988776655',
    partyName: 'Chamunda Kuwadava',
    partyPhone: '9988776655',
    amount: 30000,
    remaining: 0,
    forOpening: true,
    mode: 'cash',
    date: '2026-12-07',
    groupId: 'grp-1',
  });

  // Increase 30,000 -> 60,000: 48,141 opening + 11,859 bill
  const incPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [],
    oldAdvances: [openAdv],
    openingDueRemaining: 48141,
    salesById: new Map([['s-open-bill', bill]]),
    customer: { key: 'phone:9988776655', name: 'Chamunda Kuwadava', phone: '9988776655' },
    newAmount: 60000,
    date: '2026-12-07',
    mode: 'cash',
    preferredGroupId: 'grp-1',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-08T10:00:00.000Z',
  });
  assert.equal(incPlan.saleUpdates.length, 1);
  assert.equal(incPlan.saleUpdates[0].amountPaid, 11859);
  assert.equal(incPlan.advanceOps.length, 1);
  assert.deepEqual(
    {
      type: incPlan.advanceOps[0].type,
      amount: incPlan.advanceOps[0].type === 'update' ? incPlan.advanceOps[0].amount : 0,
      remaining: incPlan.advanceOps[0].type === 'update' ? incPlan.advanceOps[0].remaining : -1,
      forOpening: incPlan.advanceOps[0].type === 'update' ? incPlan.advanceOps[0].forOpening : false,
    },
    { type: 'update', amount: 48141, remaining: 0, forOpening: true }
  );

  // Decrease 60,000 -> 40,000 after applying 60,000: bill cleared to 0, forOpening updated to 40,000
  const billAfter = {
    ...bill,
    payments: incPlan.saleUpdates[0].payments,
    amountPaid: incPlan.saleUpdates[0].amountPaid,
    paymentStatus: incPlan.saleUpdates[0].paymentStatus,
  };
  const openAdvAfter = { ...openAdv, amount: 48141, remaining: 0, forOpening: true };
  const decPlan = planCustomerGroupReallocation({
    oldSalePaymentRefs: [{ saleId: 's-open-bill', paymentId: billAfter.payments[0].id }],
    oldAdvances: [openAdvAfter],
    openingDueRemaining: 48141,
    salesById: new Map([['s-open-bill', billAfter]]),
    customer: { key: 'phone:9988776655', name: 'Chamunda Kuwadava', phone: '9988776655' },
    newAmount: 40000,
    date: '2026-12-07',
    mode: 'cash',
    preferredGroupId: 'grp-1',
    actorUid: 'u1',
    actorName: 'Test',
    now: '2026-12-08T10:00:00.000Z',
  });
  assert.equal(decPlan.saleUpdates[0].amountPaid, 0);
  assert.equal(decPlan.advanceOps[0].type, 'update');
  if (decPlan.advanceOps[0].type === 'update') {
    assert.equal(decPlan.advanceOps[0].amount, 40000);
    assert.equal(decPlan.advanceOps[0].remaining, 0);
    assert.equal(decPlan.advanceOps[0].forOpening, true);
  }
});

test('planOpeningBalanceAdvanceFixes moves unused advances onto opening balance without touching used advances', () => {
  const saved = [
    {
      id: 'sc1',
      name: 'Chamunda Kuwadava',
      nameKey: 'chamunda kuwadava',
      phone: '9988776655',
      openingDue: 48141,
      createdAt: '2026-11-01T10:00:00.000Z',
    },
    {
      id: 'sc2',
      name: 'Partial Party',
      nameKey: 'partial party',
      phone: '9222222222',
      openingDue: 10000,
      createdAt: '2026-11-01T10:00:00.000Z',
    },
  ];
  const gid = 'grp-old-chamunda';
  const s1 = mkSale({
    id: 's1',
    customer: { name: 'Chamunda Kuwadava', phone: '9988776655' },
    grandTotal: 23100,
    amountPaid: 23100,
    paymentStatus: 'paid',
    payments: [
      { id: 'p1', amount: 23100, date: '2026-12-07', mode: 'cash', groupId: gid, recordedBy: 'u1', recordedAt: '2026-12-07T10:00:00.000Z' },
    ],
  });
  const advUnusedChamunda = mkAdv({
    id: 'adv-c1',
    partyKey: 'phone:9988776655',
    partyName: 'Chamunda Kuwadava',
    partyPhone: '9988776655',
    amount: 26900,
    remaining: 26900,
    uses: [],
    groupId: gid,
    date: '2026-12-07',
  });
  // Advance already applied to a bill -> MUST NOT be touched
  const advUsedChamunda = mkAdv({
    id: 'adv-c2-used',
    partyKey: 'phone:9988776655',
    partyName: 'Chamunda Kuwadava',
    partyPhone: '9988776655',
    amount: 5000,
    remaining: 2000,
    uses: [{ saleId: 's-other', invoiceNumber: 'INV-1', amount: 3000, date: '2026-12-06' }],
    date: '2026-12-06',
  });
  // Unused advance larger than remaining opening balance (15,000 vs 10,000 opening) -> splits cleanly
  const advPartial = mkAdv({
    id: 'adv-p1',
    partyKey: 'phone:9222222222',
    partyName: 'Partial Party',
    partyPhone: '9222222222',
    amount: 15000,
    remaining: 15000,
    uses: [],
    groupId: 'grp-p1',
    date: '2026-12-07',
  });

  const plan = planOpeningBalanceAdvanceFixes({
    sales: [s1],
    salesReturns: [],
    customerAdvances: [advUnusedChamunda, advUsedChamunda, advPartial],
    savedCustomers: saved,
    generateId: () => 'new-open-doc',
  });

  assert.equal(plan.totalMoved, 36900);
  assert.equal(plan.customers.length, 2);

  const cChamunda = plan.customers.find((c) => c.customerName === 'Chamunda Kuwadava')!;
  assert.equal(cChamunda.movedAmount, 26900);
  assert.equal(cChamunda.openingRemainingBefore, 48141);
  assert.equal(cChamunda.openingRemainingAfter, 21241);
  assert.deepEqual(cChamunda.advanceIds, ['adv-c1']);

  const cPartial = plan.customers.find((c) => c.customerName === 'Partial Party')!;
  assert.equal(cPartial.movedAmount, 10000);
  assert.equal(cPartial.openingRemainingBefore, 10000);
  assert.equal(cPartial.openingRemainingAfter, 0);

  assert.equal(plan.updates.find((u) => u.advanceId === 'adv-c1')?.forOpening, true);
  assert.equal(plan.updates.find((u) => u.advanceId === 'adv-c1')?.remaining, 0);
  assert.equal(plan.updates.find((u) => u.advanceId === 'adv-c2-used'), undefined);
  assert.deepEqual(plan.updates.find((u) => u.advanceId === 'adv-p1'), {
    advanceId: 'adv-p1',
    amount: 5000,
    remaining: 5000,
    forOpening: false,
  });
  assert.equal(plan.creates.length, 1);
  assert.equal(plan.creates[0].amount, 10000);
  assert.equal(plan.creates[0].remaining, 0);
  assert.equal(plan.creates[0].forOpening, true);
  assert.equal(plan.creates[0].groupId, 'grp-p1');
});

test('customer and supplier statement PDFs tighten item rows (12pt gaps) and vertical spacing without cutting Credit', async () => {
  const s1 = mkSale({
    id: 's-tight-1',
    invoiceNumber: 'INV-2026-0301',
    notes: 'Memo / Bill No: 1201 • Bill Date: 2026-12-01',
    customer: { name: 'Tight Test Party', phone: '9876543210' },
    lines: [
      { itemId: 'i1', itemName: 'WB.30', unit: 'pcs', quantity: 3, rate: 1700, discountPct: 0, gstPct: 0, taxable: 5100, gstAmount: 0, amount: 5100, costPrice: 0 },
      { itemId: 'i2', itemName: '12V 150Ah Battery', unit: 'pcs', quantity: 2, rate: 11500, discountPct: 0, gstPct: 0, taxable: 23000, gstAmount: 0, amount: 23000, costPrice: 0 },
    ],
    subtotal: 28100,
    grandTotal: 28100,
    amountPaid: 5000,
    paymentStatus: 'partly_paid',
    payments: [
      { id: 'p1', amount: 5000, date: '2026-12-02', mode: 'bank', recordedBy: 'u1', recordedAt: '2026-12-02T10:00:00.000Z' },
    ],
    createdAt: '2026-12-01T10:00:00.000Z',
  });
  const [acc] = buildCustomerAccounts([s1], [], []);
  const pdfText = await customerStatementPdf({ customerName: acc.name, rows: acc.khataRows }).text();

  const parseOps = (text: string) => {
    const ops: { x: number; y: number; txt: string }[] = [];
    const re = /\/F[12] [\d.]+ Tf ([\d.]+) ([\d.]+) Td \(([^)]*)\) Tj/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      ops.push({ x: Number(m[1]), y: Number(m[2]), txt: m[3] });
    }
    return ops;
  };

  const ops = parseOps(pdfText);
  const salesAc = ops.find((o) => o.txt === 'Sales A/c.')!;
  const wb = ops.find((o) => o.txt === 'WB.30')!;
  const wbMid = ops.find((o) => o.txt === '3 x 1,700')!;
  const wbAmt = ops.find((o) => o.txt === '5,100')!;
  const bat = ops.find((o) => o.txt === '12V 150Ah Battery')!;
  const batMid = ops.find((o) => o.txt === '2 x 11,500')!;
  const batAmt = ops.find((o) => o.txt === '23,000')!;
  const bankRow = ops.find((o) => o.txt === 'Bank Account')!;
  const creditCol = ops.find((o) => o.txt === '5,000.00')!;

  assert.ok(salesAc && wb && wbMid && wbAmt && bat && batMid && batAmt && bankRow && creditCol);

  // Item name starts at x=188 (x.part + 2), longest name determines midX with 12pt gap
  assert.equal(wb.x, 188);
  assert.equal(bat.x, 188);
  const expectedGap = wbMid.x - (188 + textWidth('12V 150Ah Battery', 8));
  assert.ok(Math.abs(expectedGap - 12) < 0.1, `expected ~12pt gap before qty x rate, got ${expectedGap}`);
  assert.equal(wbMid.x, batMid.x, 'qty x rate column left-aligns consistently across items');

  // Amount column sits right after widest qty x rate with ~12pt gap and stays well left of Credit
  const midMaxW = Math.max(textWidth('3 x 1,700', 8), textWidth('2 x 11,500', 8));
  const amtLeftEdge = batAmt.x;
  const gapBeforeAmtCol = amtLeftEdge - (batMid.x + midMaxW);
  assert.ok(Math.abs(gapBeforeAmtCol - 12) < 0.2, `expected ~12pt gap before amount column, got ${gapBeforeAmtCol}`);
  assert.ok(wbAmt.x + textWidth('5,100', 8) < creditCol.x, 'item amount stays clear of Credit column');

  // Vertical spacing: LH = 10.2 (down ~15% from 12) and entry gap = 3.5 (half of 7)
  assert.ok(Math.abs(salesAc.y - wb.y - 10.2) < 0.05);
  assert.ok(Math.abs(wb.y - bat.y - 10.2) < 0.05);
  assert.ok(Math.abs(bat.y - bankRow.y - (10.2 + 3.5)) < 0.05);

  // Supplier statement shares the exact same tight builder
  const supText = await supplierStatementPdf({
    supplierName: 'Ganesh Traders',
    rows: [
      {
        date: '2026-12-01',
        docNo: 'G-401',
        type: 'Purc',
        account: 'Purchase A/c.',
        notes: [],
        items: [{ name: 'WB.30', quantity: 3, rate: 1700, amount: 5100 }],
        credit: 5100,
        debit: 0,
        owed: 5100,
      },
    ],
  }).text();
  const supOps = parseOps(supText);
  const supWb = supOps.find((o) => o.txt === 'WB.30')!;
  const supMid = supOps.find((o) => o.txt === '3 x 1,700')!;
  assert.ok(Math.abs(supMid.x - (188 + textWidth('WB.30', 8)) - 12) < 0.1);
  assert.equal(supWb.x, 188);
});

test('statement date defaults, d/m/yy formatting, and quick presets', () => {
  assert.equal(formatDmyShort('2026-04-01'), '1/4/26');
  assert.equal(formatDmyShort('2026-04-15'), '15/4/26');
  assert.equal(formatDmyShort('2026-12-11'), '11/12/26');

  assert.deepEqual(defaultStatementRange('2026-12-11'), { from: '2026-04-01', to: '2026-12-11' });
  assert.deepEqual(defaultStatementRange('2026-04-01'), { from: '2026-04-01', to: '2026-04-01' });
  assert.deepEqual(defaultStatementRange('2026-02-15'), { from: '2025-04-01', to: '2026-02-15' });

  const presets = statementQuickRanges('2026-12-11', ['2025-11-20', '2026-04-05']);
  assert.deepEqual(presets.thisMonth, { from: '2026-12-01', to: '2026-12-11' });
  assert.deepEqual(presets.lastMonth, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(presets.thisYear, { from: '2026-04-01', to: '2026-12-11' });
  assert.deepEqual(presets.all, { from: '2025-11-20', to: '2026-12-11' });

  // Jan rollover for Last month
  const janPresets = statementQuickRanges('2027-01-10', ['2026-05-01']);
  assert.deepEqual(janPresets.lastMonth, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(janPresets.thisYear, { from: '2026-04-01', to: '2027-01-10' });
});

test('customer and supplier statement PDFs filter by date range, carry forward Opening Balance, and total only range rows', async () => {
  const savedCust = {
    id: 'sc-range',
    name: 'Range Party',
    nameKey: 'range party',
    phone: '9888888888',
    openingDue: 10000,
    createdAt: '2026-01-01T10:00:00.000Z',
  };
  const sMar = mkSale({
    id: 's-mar',
    invoiceNumber: 'INV-2026-0010',
    notes: 'Memo / Bill No: 110 • Bill Date: 2026-03-20',
    customer: { name: 'Range Party', phone: '9888888888' },
    lines: [
      { itemId: 'i1', itemName: 'WB.30', unit: 'pcs', quantity: 2, rate: 2500, discountPct: 0, gstPct: 0, taxable: 5000, gstAmount: 0, amount: 5000, costPrice: 0 },
    ],
    grandTotal: 5000,
    amountPaid: 2000,
    paymentStatus: 'partly_paid',
    payments: [
      { id: 'p-mar', amount: 2000, date: '2026-03-25', mode: 'cash', recordedBy: 'u1', recordedAt: '2026-03-25T10:00:00.000Z' },
    ],
    createdAt: '2026-03-20T10:00:00.000Z',
  });
  const sApr1 = mkSale({
    id: 's-apr1',
    invoiceNumber: 'INV-2026-0011',
    notes: 'Memo / Bill No: 111 • Bill Date: 2026-04-01',
    customer: { name: 'Range Party', phone: '9888888888' },
    lines: [
      { itemId: 'i1', itemName: 'WB.30', unit: 'pcs', quantity: 3, rate: 1700, discountPct: 0, gstPct: 0, taxable: 5100, gstAmount: 0, amount: 5100, costPrice: 0 },
    ],
    grandTotal: 5100,
    amountPaid: 3000,
    paymentStatus: 'partly_paid',
    payments: [
      { id: 'p-apr15', amount: 3000, date: '2026-04-15', mode: 'bank', recordedBy: 'u1', recordedAt: '2026-04-15T10:00:00.000Z' },
    ],
    createdAt: '2026-04-01T10:00:00.000Z',
  });
  const sApr20 = mkSale({
    id: 's-apr20',
    invoiceNumber: 'INV-2026-0012',
    notes: 'Memo / Bill No: 112 • Bill Date: 2026-04-20',
    customer: { name: 'Range Party', phone: '9888888888' },
    lines: [
      { itemId: 'i1', itemName: 'JB.30', unit: 'pcs', quantity: 1, rate: 9999, discountPct: 0, gstPct: 0, taxable: 9999, gstAmount: 0, amount: 9999, costPrice: 0 },
    ],
    grandTotal: 9999,
    amountPaid: 0,
    paymentStatus: 'unpaid',
    payments: [],
    createdAt: '2026-04-20T10:00:00.000Z',
  });

  const [acc] = buildCustomerAccounts([sMar, sApr1, sApr20], [], [], [savedCust]);

  // 1) Range starting AFTER first entry (1/4/26..15/4/26):
  // Carried forward = 10,000 + 5,000 - 2,000 = 13,000.00 DB
  // Inside range: 01/04/2026 Sale 5,100 -> 18,100.00 DB; 15/04/2026 BRct 3,000 -> 15,100.00 DB
  // Totals: Credit 3,000.00, Debit 5,100.00, Closing 15,100.00 DB
  const rangeText = await customerStatementPdf({
    customerName: acc.name,
    rows: acc.khataRows,
    dateRange: { from: '2026-04-01', to: '2026-04-15' },
  }).text();
  assert.ok(rangeText.includes('(From 01/04/2026 To 15/04/2026)'));
  assert.ok(rangeText.includes('(Opening Balance)'));
  assert.ok(rangeText.includes('(13,000.00 DB)'));
  assert.ok(rangeText.includes('(01/04/2026)'));
  assert.ok(rangeText.includes('(15/04/2026)'));
  assert.ok(rangeText.includes('(18,100.00 DB)'));
  assert.ok(rangeText.includes('(15,100.00 DB)'));
  assert.ok(rangeText.includes('(5,100.00)'));
  assert.ok(rangeText.includes('(3,000.00)'));
  assert.equal(rangeText.includes('20/03/2026'), false);
  assert.equal(rangeText.includes('25/03/2026'), false);
  assert.equal(rangeText.includes('20/04/2026'), false);
  assert.equal(rangeText.includes('9,999'), false);

  // 2) Range starting ON or BEFORE first entry (01/03/26..31/03/26):
  // Keeps normal opening balance (10,000.00 Debit), includes March rows, excludes April rows
  const earlyText = await customerStatementPdf({
    customerName: acc.name,
    rows: acc.khataRows,
    dateRange: { from: '2026-03-01', to: '2026-03-31' },
  }).text();
  assert.ok(earlyText.includes('(From 01/03/2026 To 31/03/2026)'));
  assert.ok(earlyText.includes('(Opening Balance)'));
  assert.ok(earlyText.includes('(15,000.00)')); // Debit total = 10,000 opening + 5,000 Mar sale
  assert.ok(earlyText.includes('(13,000.00 DB)'));
  assert.equal(earlyText.includes('01/04/2026'), false);

  // 3) Supplier statement with carried-forward CR balance before 1/4/26
  const supRangeText = await supplierStatementPdf({
    supplierName: 'Ganesh Traders',
    rows: [
      { date: '', docNo: '', type: '', account: 'Opening Balance', notes: [], items: [], credit: 15000, debit: 0, owed: 15000 },
      {
        date: '2026-03-25', docNo: 'G-390', type: 'Purc', account: 'Purchase A/c.', notes: [],
        items: [{ name: 'WB.30', quantity: 2, rate: 1000, amount: 2000 }],
        credit: 2000, debit: 0, owed: 17000,
      },
      {
        date: '2026-04-05', docNo: 'G-401', type: 'Purc', account: 'Purchase A/c.', notes: [],
        items: [{ name: 'WB.30', quantity: 3, rate: 1400, amount: 4200 }],
        credit: 4200, debit: 0, owed: 21200,
      },
      { date: '2026-04-12', docNo: '', type: 'Pymt', account: 'Bank Account', notes: [], items: [], credit: 0, debit: 1200, owed: 20000 },
    ],
    dateRange: { from: '2026-04-01', to: '2026-04-15' },
  }).text();
  assert.ok(supRangeText.includes('(From 01/04/2026 To 15/04/2026)'));
  assert.ok(supRangeText.includes('(Opening Balance)'));
  assert.ok(supRangeText.includes('(17,000.00 CR)'));
  assert.ok(supRangeText.includes('(21,200.00 CR)'));
  assert.ok(supRangeText.includes('(20,000.00 CR)'));
  assert.ok(supRangeText.includes('(4,200.00)'));
  assert.ok(supRangeText.includes('(1,200.00)'));
  assert.equal(supRangeText.includes('G-390'), false);
});

test('unified party matching obeys exact name, whitespace collapse, and phone disambiguation', () => {
  const customers = buildCustomerAccounts(
    [
      mkSale({ id: 's-om', customer: { name: 'Om Plastic', phone: '9811111111' }, grandTotal: 1000 }),
      mkSale({ id: 's-raj1', customer: { name: 'Rajesh', phone: '9822222222' }, grandTotal: 500 }),
      mkSale({ id: 's-ramesh', customer: { name: '  Ramesh   Patel ', phone: '+91 98333-33333' }, grandTotal: 2500 }),
    ],
    [],
    []
  );
  const suppliers = buildSupplierSummaries([
    mkPurchase({ id: 'p-om2', supplier: { name: 'Om Plastics', phone: '9811111111' }, grandTotal: 400 }),
    mkPurchase({ id: 'p-raj2', supplier: { name: 'Rajesh', phone: '9899999999' }, grandTotal: 700 }),
    mkPurchase({ id: 'p-ramesh', supplier: { name: 'ramesh patel' }, grandTotal: 1000 }),
  ]);

  const drivers = [{ uid: 'd-raj', name: 'Rajesh', due: 300 }];
  const staff = [{ id: 'st-ram', name: 'RAMESH PATEL', toPay: 500 }];
  const links = computeLegacyMatchedLinks({ customers, suppliers, drivers, staff });

  const parties = buildUnifiedParties({
    customers,
    suppliers,
    drivers,
    staff,
    links,
    visibility: {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: true,
      canSeeStaffAmounts: true,
    },
  });

  // "Om Plastic" vs "Om Plastics" must NOT combine
  assert.equal(personNameKey('Om Plastic'), 'om plastic');
  assert.equal(personNameKey('Om Plastics'), 'om plastics');
  const om1 = parties.find((p) => p.name === 'Om Plastic');
  const om2 = parties.find((p) => p.name === 'Om Plastics');
  assert.ok(om1 && om2);
  assert.deepEqual(om1.roles, ['customer']);
  assert.deepEqual(om2.roles, ['supplier']);

  // "Ramesh Patel": Customer (with +91 phone) + Supplier (no phone) + Staff (no phone) combine cleanly
  const ramesh = parties.filter((p) => p.nameKey === 'ramesh patel');
  assert.equal(ramesh.length, 1);
  assert.deepEqual(ramesh[0].roles, ['customer', 'supplier', 'staff']);
  assert.equal(ramesh[0].phone, '+91 98333-33333');
  // net = customerDb (2500) - supplierCr (1000) - staffCr (500) = 1000
  assert.equal(ramesh[0].netBalance, 1000);

  // "Rajesh": Customer (9822222222) and Supplier (9899999999) have different phones -> never combine;
  // no-phone Driver "Rajesh" stays separate instead of bridging two conflicting phones
  const rajeshes = parties.filter((p) => p.nameKey === 'rajesh');
  assert.equal(rajeshes.length, 3);
  assert.ok(rajeshes.some((p) => p.phoneKey === '9822222222' && p.roles.length === 1 && p.hasCustomer));
  assert.ok(rajeshes.some((p) => p.phoneKey === '9899999999' && p.roles.length === 1 && p.hasSupplier));
  assert.ok(rajeshes.some((p) => !p.phoneKey && p.roles.length === 1 && p.hasDriver));

  // Matching by name + phone finds exact phone
  const pickedRaj = findMatchingUnifiedParty(parties, 'Rajesh', '9899999999');
  assert.ok(pickedRaj?.hasSupplier && !pickedRaj.hasCustomer);
});

test('signed balances, multi-role Net wording, role ordering, and privacy hiding work correctly', () => {
  const fmt = (n: number) => formatINR(n, Math.abs(n % 1) > 0.004);
  // Customer holding ₹1,200 advance (credit) -> customerDb = -1200 -> "You owe ₹1,200"
  const advOnly = buildCustomerAccounts(
    [],
    [],
    [mkAdv({ id: 'a-cust', partyKey: 'phone:9000000001', partyName: 'Credit Cust', partyPhone: '9000000001', amount: 1200, remaining: 1200 })]
  );
  // Customer owing ₹2,500 & ₹0 settled customer
  const dueCust = buildCustomerAccounts(
    [
      mkSale({ id: 's-due', customer: { name: 'Due Cust', phone: '9000000002' }, grandTotal: 2500 }),
      mkSale({ id: 's-zero', customer: { name: 'Zero Cust', phone: '9000000003' }, grandTotal: 500, amountPaid: 500, paymentStatus: 'paid' }),
      mkSale({ id: 's-multi', customer: { name: 'Mohan Bhai', phone: '9000000004' }, grandTotal: 2000 }),
    ],
    [],
    []
  );
  // Supplier with negative signedBalance (paid 1000, returned 300 -> refund_due -300) + Mohan Bhai (toPay 6000)
  const suppliers = buildSupplierSummaries(
    [
      mkPurchase({ id: 'p-ref', supplier: { name: 'Overpaid Sup', phone: '9000000005' }, grandTotal: 1000, amountPaid: 1000, returnsTotal: 300, paymentStatus: 'refund_due' }),
      mkPurchase({ id: 'p-mohan', supplier: { name: 'Mohan Bhai', phone: '9000000004' }, grandTotal: 6000 }),
    ],
    [{ id: 'sv-open', name: 'Open Sup', nameKey: 'open sup', phone: '9000000006', openingDue: -400 }]
  );

  const allCust = [...advOnly, ...dueCust];
  const drivers = [
    { uid: 'd1', name: 'Raju Driver', due: 800 },
    { uid: 'd2', name: 'Zero Driver', due: 0 },
  ];
  const staff = [
    { id: 'st1', name: 'Suresh Staff', toPay: -1500 }, // excess advance
  ];
  const visibleParties = buildUnifiedParties({
    customers: allCust,
    suppliers,
    drivers,
    staff,
    links: computeLegacyMatchedLinks({ customers: allCust, suppliers, drivers, staff }),
    visibility: {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: true,
      canSeeStaffAmounts: true,
    },
  });

  const byName = (nm: string) => visibleParties.find((p) => p.name === nm)!;
  assert.deepEqual(formatUnifiedPartyBalance(byName('Credit Cust'), fmt), { text: 'You owe ₹1,200', tone: 'amber' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Due Cust'), fmt), { text: 'Due ₹2,500', tone: 'rose' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Zero Cust'), fmt), { text: '₹0 due', tone: 'emerald' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Overpaid Sup'), fmt), { text: 'They owe ₹300', tone: 'rose' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Open Sup'), fmt), { text: 'To pay ₹400', tone: 'amber' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Raju Driver'), fmt), { text: 'To pay ₹800', tone: 'amber' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Zero Driver'), fmt), { text: 'Settled', tone: 'emerald' });
  assert.deepEqual(formatUnifiedPartyBalance(byName('Suresh Staff'), fmt), { text: 'They owe ₹1,500', tone: 'rose' });
  // Mohan Bhai: Customer +2000, Supplier +6000 -> net = 2000 - 6000 = -4000 -> Net · you pay ₹4,000
  assert.deepEqual(formatUnifiedPartyBalance(byName('Mohan Bhai'), fmt), { text: 'Net · you pay ₹4,000', tone: 'amber' });

  // Ordering for New Sale: Customers first, then Suppliers, Drivers, Staff
  const saleOrdered = searchAndOrderUnifiedParties(visibleParties, '', 'sale', 50);
  const firstSupOnlyIdx = saleOrdered.findIndex((p) => !p.hasCustomer && p.hasSupplier);
  const firstDrvOnlyIdx = saleOrdered.findIndex((p) => !p.hasCustomer && !p.hasSupplier && p.hasDriver);
  const firstStfOnlyIdx = saleOrdered.findIndex((p) => !p.hasCustomer && !p.hasSupplier && !p.hasDriver && p.hasStaff);
  assert.ok(firstSupOnlyIdx > 0 && firstDrvOnlyIdx > firstSupOnlyIdx && firstStfOnlyIdx > firstDrvOnlyIdx);

  // Ordering for New Purchase: Suppliers first, then Customers, Drivers, Staff
  const purchaseOrdered = searchAndOrderUnifiedParties(visibleParties, '', 'purchase', 50);
  const firstCustOnlyIdx = purchaseOrdered.findIndex((p) => !p.hasSupplier && p.hasCustomer);
  const pDrvIdx = purchaseOrdered.findIndex((p) => !p.hasSupplier && !p.hasCustomer && p.hasDriver);
  const pStfIdx = purchaseOrdered.findIndex((p) => !p.hasSupplier && !p.hasCustomer && !p.hasDriver && p.hasStaff);
  assert.ok(firstCustOnlyIdx > 0 && pDrvIdx > firstCustOnlyIdx && pStfIdx > pDrvIdx);

  // Privacy: hide driver and staff amounts when user lacks canManageRides / canViewStaffSalary
  const restrictedDrivers = [{ uid: 'd1', name: 'Due Cust', due: 500 }]; // multi-role Customer + Driver
  const restrictedStaff = [{ id: 'st1', name: 'Suresh Staff', toPay: -1500 }];
  const restrictedParties = buildUnifiedParties({
    customers: dueCust,
    suppliers,
    drivers: restrictedDrivers,
    staff: restrictedStaff,
    links: computeLegacyMatchedLinks({
      customers: dueCust,
      suppliers,
      drivers: restrictedDrivers,
      staff: restrictedStaff,
    }),
    visibility: {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: false,
      canSeeStaffAmounts: false,
    },
  });
  const rDueCustDriver = restrictedParties.find((p) => p.name === 'Due Cust')!;
  assert.deepEqual(rDueCustDriver.roles, ['customer', 'driver']);
  assert.equal(formatUnifiedPartyBalance(rDueCustDriver, fmt), null);
  const rSuresh = restrictedParties.find((p) => p.name === 'Suresh Staff')!;
  assert.equal(formatUnifiedPartyBalance(rSuresh, fmt), null);
  // Pure customer without driver/staff stays visible
  const rZero = restrictedParties.find((p) => p.name === 'Zero Cust')!;
  assert.deepEqual(formatUnifiedPartyBalance(rZero, fmt), { text: '₹0 due', tone: 'emerald' });
});

test('Part 2: getVisiblePartySummary produces exact signed wording and respects privacy per role', () => {
  const fmt = (n: number) => formatINR(n, Math.abs(n % 1) > 0.004);
  const customers = buildCustomerAccounts(
    [mkSale({ id: 's-all', customer: { name: 'Kiran Patel', phone: '9876543210' }, grandTotal: 5000 })],
    [],
    []
  );
  const suppliers = buildSupplierSummaries([
    mkPurchase({ id: 'p-all', supplier: { name: 'Kiran Patel' }, grandTotal: 2000 }),
  ]);

  const kiranDrivers = [{ uid: 'drv-k', name: 'Kiran Patel', due: 800 }];
  const kiranStaff = [{ id: 'st-k', name: 'Kiran Patel', toPay: -1500 }]; // excess advance -> staff owes you ₹1,500
  const [kiran] = buildUnifiedParties({
    customers,
    suppliers,
    drivers: kiranDrivers,
    staff: kiranStaff,
    links: computeLegacyMatchedLinks({
      customers,
      suppliers,
      drivers: kiranDrivers,
      staff: kiranStaff,
    }),
    visibility: {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: true,
      canSeeStaffAmounts: true,
    },
  });

  // Full visibility: Net = 5000 - 2000 - 800 - (-1500) = +3700
  const full = getVisiblePartySummary(
    kiran,
    {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: true,
      canSeeStaffAmounts: true,
    },
    fmt
  );
  assert.equal(full.hasCombined, true);
  assert.deepEqual(full.visibleRoles, ['customer', 'supplier', 'driver', 'staff']);
  assert.equal(full.visibleNet, 3700);
  assert.equal(full.netBadge.text, 'Net · they owe you ₹3,700');
  assert.deepEqual(
    full.breakdown.map((b) => b.text),
    [
      'As customer, they owe you ₹5,000',
      'As supplier, you owe them ₹2,000',
      'As driver, you owe them ₹800',
      'As staff, they owe you ₹1,500',
    ]
  );

  // Restricted user (no Rides, no Staff salary): sees ONLY Customer + Supplier, Net = 5000 - 2000 = 3000
  const noDriverNoStaff = getVisiblePartySummary(
    kiran,
    {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: false,
      canSeeStaffAmounts: false,
    },
    fmt
  );
  assert.equal(noDriverNoStaff.hasCombined, true);
  assert.deepEqual(noDriverNoStaff.visibleRoles, ['customer', 'supplier']);
  assert.equal(noDriverNoStaff.visibleNet, 3000);
  assert.equal(noDriverNoStaff.netBadge.text, 'Net · they owe you ₹3,000');

  // Person who is ONLY Customer + Staff viewed by user without Staff salary -> hasCombined is false (zero leak)
  const kiranStaffOnly = [{ id: 'st-k', name: 'Kiran Patel', toPay: 9000 }];
  const [custStaffOnly] = buildUnifiedParties({
    customers,
    suppliers: [],
    drivers: [],
    staff: kiranStaffOnly,
    links: computeLegacyMatchedLinks({
      customers,
      suppliers: [],
      drivers: [],
      staff: kiranStaffOnly,
    }),
  });
  const hiddenStaff = getVisiblePartySummary(
    custStaffOnly,
    {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: false,
      canSeeStaffAmounts: false,
    },
    fmt
  );
  assert.equal(hiddenStaff.hasCombined, false);
  assert.deepEqual(hiddenStaff.visibleRoles, ['customer']);
  assert.equal(hiddenStaff.visibleNet, 5000);

  // Reverse signs: customer holding credit (-1200) + supplier owing you (-400) -> Net = -1200 - (-400) = -800
  const [advCust] = buildCustomerAccounts(
    [],
    [],
    [mkAdv({ id: 'a-rev', partyKey: 'phone:9111111111', partyName: 'Rev Party', partyPhone: '9111111111', amount: 1200, remaining: 1200 })]
  );
  const [ovSup] = buildSupplierSummaries([
    mkPurchase({ id: 'p-rev', supplier: { name: 'Rev Party', phone: '9111111111' }, grandTotal: 1000, amountPaid: 1000, returnsTotal: 400, paymentStatus: 'refund_due' }),
  ]);
  const [rev] = buildUnifiedParties({
    customers: [advCust],
    suppliers: [ovSup],
    drivers: [],
    staff: [],
    links: computeLegacyMatchedLinks({
      customers: [advCust],
      suppliers: [ovSup],
      drivers: [],
      staff: [],
    }),
  });
  const revSum = getVisiblePartySummary(
    rev,
    { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true },
    fmt
  );
  assert.equal(revSum.visibleNet, -800);
  assert.equal(revSum.netBadge.text, 'Net · you owe them ₹800');
  assert.deepEqual(
    revSum.breakdown.map((b) => b.text),
    ['As customer, you owe them ₹1,200', 'As supplier, they owe you ₹400']
  );
});

test('Part 3: combinedStatementPdf merges all 4 roles, matches net balance, carries forward opening balance, and enforces privacy', async () => {
  // Customer: opening +500, Sale 4000 (2026-04-05), Cash payment 1000 (2026-04-12) -> customerDb = +3500
  const sale = mkSale({
    id: 's-comb',
    invoiceNumber: 'INV-2026-0100',
    customer: { name: 'Kiran Patel', phone: '9876543210' },
    grandTotal: 4000,
    amountPaid: 1000,
    paymentStatus: 'partly_paid',
    createdAt: '2026-04-05T10:00:00Z',
    payments: [{ id: 'sp-1', amount: 1000, date: '2026-04-12', mode: 'cash', recordedBy: 'Owner', recordedAt: '2026-04-12T10:00:00Z' }],
    lines: [{ itemId: 'i1', itemName: 'Part A', quantity: 4, rate: 1000, gstPct: 0, amount: 4000 } as any],
  });
  const customers = buildCustomerAccounts(
    [sale],
    [],
    [],
    [{ id: 'sc-1', name: 'Kiran Patel', nameKey: 'kiran patel', phone: '9876543210', openingDue: 500, createdAt: '2026-04-01T00:00:00Z' }]
  );

  // Supplier: openingDue -300 (you owe 300), Purchase 2200 (2026-04-08), Bank payment 700 (2026-04-15) -> supplierCr = 2200 - 700 - (-300) = +1800
  const purchase = mkPurchase({
    id: 'p-comb',
    poNumber: 'PO-1',
    supplier: { name: 'Kiran Patel', phone: '9876543210' },
    grandTotal: 2200,
    amountPaid: 700,
    paymentStatus: 'partly_paid',
    createdAt: '2026-04-08T10:00:00Z',
    receipts: [{ id: 'rec-1', billNumber: 'SUP-55', billDate: '2026-04-08', date: '2026-04-08', items: [] } as any],
    payments: [{ id: 'pp-1', amount: 700, date: '2026-04-15', mode: 'bank', recordedBy: 'Owner', recordedAt: '2026-04-15T10:00:00Z' }],
    lines: [{ itemId: 'rm1', itemName: 'Steel Rod', quantity: 2, rate: 1100, gstPct: 0, amount: 2200 } as any],
  });
  const suppliers = buildSupplierSummaries(
    [purchase],
    [{ id: 'ss-1', name: 'Kiran Patel', nameKey: 'kiran patel', phone: '9876543210', openingDue: -300 }]
  );

  // Driver: Approved ride 600 (2026-04-10), Rejected ride 999 (ignored!), Driver payment 200 (2026-04-18) -> driverCr = +400
  const rides: any[] = [
    { id: 'r1', driverUid: 'drv-k', driverName: 'Kiran Patel', rideDate: '2026-04-10', month: '2026-04', status: 'approved', charge: 600, stops: [{ transportName: 'Laxmi', parcels: 3 }] },
    { id: 'r2', driverUid: 'drv-k', driverName: 'Kiran Patel', rideDate: '2026-04-11', month: '2026-04', status: 'rejected', charge: 999, stops: [] },
  ];
  const driverPayments: DriverPayment[] = [
    { id: 'dp1', driverUid: 'drv-k', driverName: 'Kiran Patel', type: 'payment', date: '2026-04-18', month: '2026-04', amount: 200, mode: 'cash', createdAt: '2026-04-18T10:00:00Z', createdByUid: 'u1', createdByName: 'Owner' },
  ];

  // Staff: Salary 1000 (2026-04-01), Advance 1500 (2026-04-20) -> staffCr = -500 (staff owes you 500)
  const staffEntries: any[] = [
    { id: 'se1', staffId: 'st-k', kind: 'salary', date: '2026-04-01', month: '2026-04', amount: 1000 },
    { id: 'se2', staffId: 'st-k', kind: 'advance', date: '2026-04-20', amount: 1500, mode: 'upi' },
  ];

  // Expected combined net = customerDb (3500) - supplierCr (1800) - driverCr (400) - staffCr (-500) = +1800 DB
  const combDrivers = [{ uid: 'drv-k', name: 'Kiran Patel', due: 400 }];
  const combStaff = [{ id: 'st-k', name: 'Kiran Patel', toPay: -500 }];
  const [party] = buildUnifiedParties({
    customers,
    suppliers,
    drivers: combDrivers,
    staff: combStaff,
    links: computeLegacyMatchedLinks({
      customers,
      suppliers,
      drivers: combDrivers,
      staff: combStaff,
    }),
    visibility: {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: true,
      canSeeStaffAmounts: true,
    },
  });
  assert.equal(party.netBalance, 1800);

  const supplierRows = buildSupplierStatementRows(suppliers[0], [purchase], []);
  const ledgerRows = buildCombinedLedgerRows({
    customerRows: customers[0].khataRows,
    supplierRows,
    driverRides: rides,
    driverPayments,
    staffEntries,
  });

  // First row is combined Opening Balance: +500 (customer) - 300 (supplier) = +200 DB
  assert.equal(ledgerRows[0].account, 'Opening Balance');
  assert.equal(ledgerRows[0].debit, 200);
  assert.equal(ledgerRows[0].credit, 0);
  assert.equal(ledgerRows[0].balanceAfter, 200);

  // Rejected ride must NOT appear
  assert.ok(!ledgerRows.some((r) => r.credit === 999));

  // Final balance matches party.netBalance (+1800 DB) to the exact rupee
  assert.equal(ledgerRows[ledgerRows.length - 1].balanceAfter, 1800);

  // Full PDF text verification with mid-range date filter (2026-04-12 .. 2026-04-25)
  // Entries before 2026-04-12: Opening (+200) - Salary 1000 (04-01) + Sale 4000 (04-05) - Purchase 2200 (04-08) - Ride 600 (04-10) = +400 DB
  // Entries in [2026-04-12, 2026-04-25]: Cust Pymt -1000 (04-12) + Sup Pymt +700 (04-15) + Driver Pymt +200 (04-18) + Staff Adv +1500 (04-20) -> closing = 400 - 1000 + 700 + 200 + 1500 = +1800 DB
  const pdfBlob = combinedStatementPdf({
    partyName: 'Kiran Patel',
    customerRows: customers[0].khataRows,
    supplierRows,
    driverRides: rides,
    driverPayments,
    staffEntries,
    dateRange: { from: '2026-04-12', to: '2026-04-25' },
  });
  const pdfText = await pdfBlob.text();
  assert.match(pdfText, /Account Statement For Kiran Patel/);
  assert.match(pdfText, /From 12\/04\/2026 To 25\/04\/2026/);
  assert.match(pdfText, /Opening Balance/);
  assert.match(pdfText, /400\.00 DB/);
  assert.match(pdfText, /1,800\.00 DB/);
  assert.doesNotMatch(pdfText, /combined/i);
  assert.doesNotMatch(pdfText, /As customer|As supplier|As driver|As staff/i);

  // Privacy enforcement in prepareCombinedStatementData:
  // User without Driver or Staff permissions gets zero driver/staff entries in the combined statement
  const restrictedPrep = prepareCombinedStatementData(
    party,
    {
      canSeeCustomerAmounts: true,
      canSeeSupplierAmounts: true,
      canSeeDriverAmounts: false,
      canSeeStaffAmounts: false,
    },
    { purchases: [purchase], purchaseReturns: [], rides, driverPayments, staffEntries }
  );
  assert.equal(restrictedPrep.driverRides.length, 0);
  assert.equal(restrictedPrep.driverPayments.length, 0);
  assert.equal(restrictedPrep.staffEntries.length, 0);
  const restrictedLedger = buildCombinedLedgerRows(restrictedPrep);
  // Customer (3500) - Supplier (1800) = +1700 DB
  assert.equal(restrictedLedger[restrictedLedger.length - 1].balanceAfter, 1700);
});

test('Single-role Staff (with piece work lines) and Driver statements omit Combined text and close with exact CR balance', async () => {
  const staffPdf = combinedStatementPdf({
    partyName: 'Vikram Singh',
    staffEntries: [
      {
        id: 'w1',
        kind: 'work',
        date: '2026-04-03',
        amount: 600,
        lines: [{ name: 'Battery Box', qty: 10, rate: 60, amount: 600 }],
      },
      {
        id: 'p1',
        kind: 'payment',
        date: '2026-04-10',
        amount: 250,
        mode: 'cash',
      },
    ],
    dateRange: { from: '2026-04-05', to: '2026-04-30' },
  });
  const staffText = await staffPdf.text();
  assert.match(staffText, /Account Statement For Vikram Singh/);
  assert.match(staffText, /From 05\/04\/2026 To 30\/04\/2026/);
  assert.match(staffText, /Opening Balance/);
  assert.match(staffText, /600\.00 CR/);
  assert.match(staffText, /350\.00 CR/);
  assert.doesNotMatch(staffText, /combined/i);

  // Full range check for piece work item names
  const fullStaffText = await combinedStatementPdf({
    partyName: 'Vikram Singh',
    staffEntries: [
      {
        id: 'w1',
        kind: 'work',
        date: '2026-04-03',
        amount: 600,
        lines: [{ name: 'Battery Box', qty: 10, rate: 60, amount: 600 }],
      },
    ],
  }).text();
  assert.match(fullStaffText, /Battery Box/);
  assert.match(fullStaffText, /600\.00 CR/);

  const driverText = await combinedStatementPdf({
    partyName: 'Mahesh Auto',
    driverRides: [
      { id: 'r1', rideDate: '2026-04-04', status: 'approved', charge: 900, stops: [{ transportName: 'VRL', parcels: 4 }] },
      { id: 'r2', rideDate: '2026-04-06', status: 'pending', charge: 500, stops: [] },
    ],
    driverPayments: [
      { id: 'dp1', date: '2026-04-12', amount: 300, mode: 'upi' },
    ],
    dateRange: { from: '2026-04-01', to: '2026-04-30' },
  }).text();
  assert.match(driverText, /Account Statement For Mahesh Auto/);
  assert.match(driverText, /600\.00 CR/);
  assert.doesNotMatch(driverText, /combined/i);
});
