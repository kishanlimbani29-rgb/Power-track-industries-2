import assert from 'node:assert/strict';
import test from 'node:test';
import {
  billFinancialYear,
  billNumberDocId,
  formatBillDateForError,
  parseBillNumber,
  parseSaleNotesMeta,
  replaceMemoInNotes,
} from '../src/utils/billSeries';

test('billFinancialYear maps 1 April to 31 March boundaries accurately', () => {
  assert.equal(billFinancialYear('2026-03-31'), '2025-26');
  assert.equal(billFinancialYear('2026-04-01'), '2026-27');
  assert.equal(billFinancialYear('2026-12-15'), '2026-27');
  assert.equal(billFinancialYear('2027-03-31'), '2026-27');
  assert.equal(billFinancialYear('2027-04-01'), '2027-28');
  assert.equal(billFinancialYear('2099-06-01'), '2099-00');
  assert.equal(billFinancialYear('', '2025-05-10T10:00:00Z'), '2025-26');
});

test('parseBillNumber normalises numeric vs text bill numbers', () => {
  assert.equal(parseBillNumber(''), null);
  assert.equal(parseBillNumber('   '), null);
  assert.equal(parseBillNumber(null), null);

  assert.deepEqual(parseBillNumber('01285'), {
    billNo: '01285',
    normalisedNo: '1285',
    isNumeric: true,
    numericValue: 1285,
  });
  assert.deepEqual(parseBillNumber(' 42 '), {
    billNo: '42',
    normalisedNo: '42',
    isNumeric: true,
    numericValue: 42,
  });

  assert.deepEqual(parseBillNumber(' a/12 '), {
    billNo: 'a/12',
    normalisedNo: 'A-12',
    isNumeric: false,
    numericValue: null,
  });
  assert.deepEqual(parseBillNumber('Cash-7'), {
    billNo: 'Cash-7',
    normalisedNo: 'CASH-7',
    isNumeric: false,
    numericValue: null,
  });
});

test('billNumberDocId builds FY-scoped unique document ids', () => {
  assert.equal(billNumberDocId('2026-27', '01285'), '2026-27_1285');
  assert.equal(billNumberDocId('2026-27', 'ab/12'), '2026-27_AB-12');
  assert.equal(billNumberDocId('2026-27', '  '), null);
});

test('parseSaleNotesMeta and replaceMemoInNotes preserve bill metadata cleanly', () => {
  const parsed = parseSaleNotesMeta(
    'Memo / Bill No: 1285 • Bill Date: 2026-12-15 • Urgent delivery',
    '2026-12-14T10:00:00Z'
  );
  assert.equal(parsed.memoNumber, '1285');
  assert.equal(parsed.billDate, '2026-12-15');
  assert.equal(parsed.hasBillDateMeta, true);
  assert.equal(parsed.notes, 'Urgent delivery');

  const noDate = parseSaleNotesMeta('Memo / Bill No: 99', '2026-03-20T09:00:00Z');
  assert.equal(noDate.memoNumber, '99');
  assert.equal(noDate.billDate, '2026-03-20');
  assert.equal(noDate.hasBillDateMeta, false);
  assert.equal(noDate.notes, '');

  assert.equal(
    replaceMemoInNotes('Memo / Bill No: 1285 • Bill Date: 2026-12-15 • Urgent', '1286'),
    'Memo / Bill No: 1286 • Bill Date: 2026-12-15 • Urgent'
  );
  assert.equal(
    replaceMemoInNotes('Memo / Bill No: 1285 • Bill Date: 2026-12-15', ''),
    'Bill Date: 2026-12-15'
  );
});

test('formatBillDateForError renders readable dates', () => {
  assert.equal(formatBillDateForError('2026-12-15'), '15 Dec 2026');
  assert.equal(formatBillDateForError('2026-04-01'), '1 Apr 2026');
});
