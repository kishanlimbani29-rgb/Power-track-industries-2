import { Purchase, PurchaseReturn, Sale, SalesReturn } from '../types/inventory';
import { PdfDoc, pdfDate, pdfMoney, textWidth } from './tradePdf';
import { moneyPosition } from './tradeMath';

const BUSINESS = 'Power Track Industries (PTI)';

// ---------------------------------------------------------------------------
// The bill no. customers see is the one typed in the "Memo / Bill No" box (kept in the sale's notes,
// e.g. "Memo / Bill No: 1269 • Bill Date: 2026-12-02"). The app's own number (INV-2026-0001) stays
// inside the app and is not printed on bills or statements.
// ---------------------------------------------------------------------------
const noteParts = (notes?: string | null) =>
  String(notes || '').split(' • ').map((p) => p.trim()).filter(Boolean);

/** The customer's bill no. ("1269"), or '' if none was typed. */
export function saleBillNumber(s: { notes?: string | null }): string {
  for (const p of noteParts(s.notes)) if (p.startsWith('Memo / Bill No:')) return p.slice('Memo / Bill No:'.length).trim();
  return '';
}

/** Bill date typed on the sale (YYYY-MM-DD), or ''. */
function saleBillDate(s: { notes?: string | null }): string {
  for (const p of noteParts(s.notes)) {
    if (p.startsWith('Bill Date:')) {
      const d = p.slice('Bill Date:'.length).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    }
  }
  return '';
}

/** The sale's notes without the bill no. and bill date (those are printed at the top of the bill). */
function saleOtherNotes(s: { notes?: string | null }): string {
  return noteParts(s.notes)
    .filter((p) => !p.startsWith('Memo / Bill No:') && !p.startsWith('Bill Date:'))
    .join(' • ');
}

/** File name of the bill PDF, e.g. "Bill 1269 - Dineshbhai Shalby.pdf". */
export function saleInvoiceFileName(s: Pick<Sale, 'notes' | 'createdAt' | 'customer'>): string {
  const no = saleBillNumber(s);
  const name = (s.customer?.name || 'Customer').trim();
  return no ? `Bill ${no} - ${name}.pdf` : `Bill - ${name} - ${pdfDate(saleBillDate(s) || s.createdAt)}.pdf`;
}

/** Share title of the bill PDF, e.g. "Bill 1269". */
export function saleInvoiceTitle(s: Pick<Sale, 'notes' | 'customer'>): string {
  const no = saleBillNumber(s);
  return no ? `Bill ${no}` : `Bill for ${s.customer?.name || 'customer'}`;
}

export function salesReturnFileName(r: Pick<SalesReturn, 'returnNo' | 'customerName' | 'date' | 'createdAt'>): string {
  const no = (r.returnNo || '').trim();
  const name = (r.customerName || 'Customer').trim();
  return no ? `Return ${no} - ${name}.pdf` : `Return - ${name} - ${pdfDate(r.date || r.createdAt)}.pdf`;
}

export function salesReturnTitle(r: Pick<SalesReturn, 'returnNo' | 'returnNumber'>): string {
  const no = (r.returnNo || '').trim();
  return no ? `Return ${no}` : `Credit note ${r.returnNumber}`;
}

/**
 * Swaps app numbers (INV-2026-0044) in a text for the customer's bill no.
 * 'hash' (app screens): "#1196", or the app number if the bill has no bill no.
 * 'words' (PDFs): "Bill No. 1196", or "bill" if the bill has no bill no.
 */
export function billRefMapper(sales: { invoiceNumber: string; notes?: string | null }[]) {
  const nos = new Map<string, string>();
  for (const s of sales) if (s && s.invoiceNumber) nos.set(s.invoiceNumber, saleBillNumber(s));
  return (text: string | null | undefined, style: 'hash' | 'words' = 'hash'): string =>
    String(text ?? '').replace(/INV-\d{4}-\d{4,}/g, (inv) => {
      const no = nos.get(inv);
      if (no) return style === 'hash' ? `#${no}` : `Bill No. ${no}`;
      return style === 'hash' ? inv : 'bill';
    });
}

function header(pdf: PdfDoc, title: string, number: string, date: string, refLine = `No. ${number}`, showBusiness = true) {
  if (showBusiness) {
    pdf.text(pdf.left, pdf.y + 20, BUSINESS, 20, { bold: true });
    pdf.text(pdf.right, pdf.y + 14, title, 13, { bold: true, align: 'right' });
  } else {
    // Purchase papers: no company name at the top left, the document title goes there instead
    pdf.text(pdf.left, pdf.y + 18, title, 18, { bold: true });
  }
  pdf.text(pdf.right, pdf.y + 30, refLine, 10, { align: 'right' });
  pdf.text(pdf.right, pdf.y + 44, `Date: ${date}`, 10, { align: 'right', gray: true });
  pdf.y += 56;
  pdf.line(pdf.left, pdf.y, pdf.right, pdf.y, 1.2, false);
  pdf.gap(14);
}

function party(pdf: PdfDoc, label: string, p: { name: string; phone?: string; gstin?: string; address?: string }, extra: string[] = []) {
  const startY = pdf.y;
  pdf.text(pdf.left, pdf.y + 9, label.toUpperCase(), 8, { bold: true, gray: true });
  pdf.y += 14;
  pdf.para(p.name, 12, { bold: true, width: pdf.width / 2 });
  if (p.address) pdf.para(p.address, 9, { width: pdf.width / 2, gray: true });
  if (p.phone) pdf.para(`Phone: ${p.phone}`, 9, { width: pdf.width / 2 });
  const leftEnd = pdf.y;
  let y = startY + 9;
  for (const e of extra) {
    pdf.text(pdf.right, y, e, 9, { align: 'right' });
    y += 13;
  }
  pdf.y = Math.max(leftEnd, y);
  pdf.gap(12);
}

function footer(pdf: PdfDoc, lines: string[]) {
  pdf.gap(18);
  for (const l of lines) pdf.para(l, 8, { gray: true });
  pdf.gap(26);
  pdf.ensure(30);
  pdf.line(pdf.right - 160, pdf.y, pdf.right, pdf.y, 0.6, false);
  pdf.text(pdf.right - 80, pdf.y + 12, 'Authorised signatory', 8, { align: 'center', gray: true });
  pdf.y += 16;
}

export function saleInvoicePdf(sale: Sale): Blob {
  const pdf = new PdfDoc();
  // Customers see their own bill no. and bill date. The app's number (INV-...) is not printed.
  const billNo = saleBillNumber(sale);
  const billDate = pdfDate(saleBillDate(sale) || sale.createdAt);
  pdf.text(pdf.left, pdf.y + 20, BUSINESS, 20, { bold: true });
  pdf.text(pdf.right, pdf.y + 14, 'SALE INVOICE', 13, { bold: true, align: 'right' });
  if (billNo) {
    pdf.text(pdf.right, pdf.y + 30, `Bill No. ${billNo}`, 10, { align: 'right' });
    pdf.text(pdf.right, pdf.y + 44, `Date: ${billDate}`, 10, { align: 'right', gray: true });
  } else {
    pdf.text(pdf.right, pdf.y + 30, `Date: ${billDate}`, 10, { align: 'right', gray: true });
  }
  pdf.y += 56;
  pdf.line(pdf.left, pdf.y, pdf.right, pdf.y, 1.2, false);
  pdf.gap(14);
  const extra: string[] = [];
  if (sale.vehicleNumber) extra.push(`Vehicle: ${sale.vehicleNumber}`);
  if (sale.trackingNumber) extra.push(`LR / Tracking: ${sale.trackingNumber}`);
  if (sale.status === 'cancelled') extra.push('Status: CANCELLED');
  party(pdf, 'Bill to', sale.customer, extra);
  pdf.table(
    [
      { title: 'Item', frac: 0.44 },
      { title: 'Qty', frac: 0.14, align: 'right' },
      { title: 'Rate', frac: 0.14, align: 'right' },
      { title: 'Disc', frac: 0.10, align: 'right' },
      { title: 'Amount', frac: 0.18, align: 'right' },
    ],
    sale.lines.map((l) => [
      l.itemName + (l.sku ? ` (${l.sku})` : ''),
      `${l.quantity} ${l.unit}`,
      l.rate === 0 ? 'FREE' : pdfMoney(l.rate).replace('Rs. ', ''),
      l.discountPct ? `${l.discountPct}%` : '-',
      l.rate === 0 ? 'FREE' : pdfMoney(l.amount).replace('Rs. ', ''),
    ])
  );
  pdf.gap(10);
  const pos = moneyPosition(sale);
  const rows = [
    { label: 'Subtotal', value: pdfMoney(sale.subtotal) },
    { label: 'Invoice total', value: pdfMoney(sale.grandTotal), bold: true },
  ];
  if (sale.returnsTotal) rows.push({ label: 'Less: returns (credit notes)', value: `- ${pdfMoney(sale.returnsTotal)}` });
  if (sale.amountPaid) rows.push({ label: 'Paid', value: `- ${pdfMoney(sale.amountPaid - (sale.refundedTotal || 0))}` });
  rows.push({ label: pos.balance >= 0 ? 'Balance due' : 'Refund due', value: pdfMoney(Math.abs(pos.balance)), bold: true });
  pdf.totals(rows);
  footer(pdf, [
    saleOtherNotes(sale) ? `Notes: ${saleOtherNotes(sale)}` : '',
    'Goods once sold are subject to the terms agreed with the customer. This is a computer-generated invoice.',
  ].filter(Boolean));
  return pdf.toBlob();
}

/** The supplier's own bill no. ("1196"), typed as "Supplier bill no." when the goods were received; '' if none. */
export function purchaseBillNumber(po: Pick<Purchase, 'receipts'>): string {
  return (po.receipts || []).find((r) => r.billNumber)?.billNumber?.trim() || '';
}

/** Supplier's bill date, else the day the purchase was entered. */
function purchaseBillDateIso(po: Pick<Purchase, 'receipts' | 'createdAt'>): string {
  return (po.receipts || []).find((r) => r.billDate)?.billDate || po.createdAt;
}

/** File name of the purchase bill PDF, e.g. "Purchase bill 1196 - Ganesh Traders.pdf". */
export function purchaseFileName(po: Pick<Purchase, 'receipts' | 'createdAt' | 'supplier' | 'poNumber'>): string {
  const no = purchaseBillNumber(po);
  const name = (po.supplier?.name || 'Supplier').trim();
  return no ? `Purchase bill ${no} - ${name}.pdf` : `Purchase bill - ${name} - ${pdfDate(purchaseBillDateIso(po))}.pdf`;
}

/** Share title of the purchase bill PDF. */
export function purchaseTitle(po: Pick<Purchase, 'receipts' | 'supplier'>): string {
  const no = purchaseBillNumber(po);
  return no ? `Purchase bill ${no}` : `Purchase from ${po.supplier?.name || 'supplier'}`;
}

export function purchaseOrderPdf(po: Purchase, showPrices: boolean): Blob {
  const pdf = new PdfDoc();
  const billNo = purchaseBillNumber(po);
  header(pdf, 'PURCHASE BILL', po.poNumber, pdfDate(purchaseBillDateIso(po)), billNo ? `Bill No. ${billNo}` : '', false);
  const extra = [`Status: ${po.status.replace('_', ' ').toUpperCase()}`];
  if (po.expectedDate) extra.unshift(`Expected: ${pdfDate(po.expectedDate)}`);
  party(pdf, 'Supplier', po.supplier, extra);
  if (showPrices) {
    pdf.table(
      [
        { title: 'Item', frac: 0.44 },
        { title: 'Ordered', frac: 0.14, align: 'right' },
        { title: 'Received', frac: 0.14, align: 'right' },
        { title: 'Rate', frac: 0.14, align: 'right' },
        { title: 'Amount', frac: 0.14, align: 'right' },
      ],
      po.lines.map((l) => [
        l.itemName + (l.sku ? ` (${l.sku})` : ''),
        `${l.quantity} ${l.unit}`,
        `${(po.receivedQty || {})[l.itemId] || 0}`,
        pdfMoney(l.rate).replace('Rs. ', ''),
        pdfMoney(l.amount).replace('Rs. ', ''),
      ])
    );
    pdf.gap(10);
    pdf.totals([
      { label: 'Subtotal', value: pdfMoney(po.subtotal) },
      { label: 'Order total', value: pdfMoney(po.grandTotal), bold: true },
    ]);
  } else {
    pdf.table(
      [
        { title: 'Item', frac: 0.6 },
        { title: 'Ordered', frac: 0.2, align: 'right' },
        { title: 'Received', frac: 0.2, align: 'right' },
      ],
      po.lines.map((l) => [l.itemName, `${l.quantity} ${l.unit}`, `${(po.receivedQty || {})[l.itemId] || 0}`])
    );
  }
  footer(pdf, [po.notes ? `Notes: ${po.notes}` : ''].filter(Boolean));
  return pdf.toBlob();
}

function noteTable(pdf: PdfDoc, lines: SalesReturn['lines']) {
  pdf.table(
    [
      { title: 'Item', frac: 0.46 },
      { title: 'Qty', frac: 0.18, align: 'right' },
      { title: 'Rate', frac: 0.18, align: 'right' },
      { title: 'Amount', frac: 0.18, align: 'right' },
    ],
    lines.map((l) => [
      l.itemName,
      `${l.quantity} ${l.unit}`,
      pdfMoney(l.rate).replace('Rs. ', ''),
      pdfMoney(l.amount).replace('Rs. ', ''),
    ])
  );
}

export function salesReturnPdf(ret: SalesReturn, sale?: Sale): Blob {
  const pdf = new PdfDoc();
  const no = (ret.returnNo || '').trim();
  const refLine = no ? `Return No. ${no}` : `No. ${ret.returnNumber}`;
  header(pdf, 'CREDIT NOTE', ret.returnNumber, pdfDate(ret.date || ret.createdAt), refLine);
  const isFree = Boolean(ret.freeReturn || !ret.invoiceNumber);
  const extra = [
    !isFree ? `Against invoice: ${ret.invoiceNumber}` : '',
    `Reason: ${ret.reason}`,
    `Condition: ${ret.condition === 'good' ? 'Good - back to stock' : 'Damaged'}`,
  ].filter(Boolean);
  party(pdf, 'Customer', sale?.customer || { name: ret.customerName, phone: ret.customerPhone }, extra);
  noteTable(pdf, ret.lines);
  pdf.gap(10);
  pdf.totals([{ label: 'Credit note total', value: pdfMoney(ret.total), bold: true }]);
  footer(
    pdf,
    [
      ret.notes ? `Notes: ${ret.notes}` : '',
      isFree
        ? 'This amount is credited to the customer account.'
        : 'This amount is credited to the customer against the invoice above.',
    ].filter(Boolean)
  );
  return pdf.toBlob();
}

export function purchaseReturnPdf(ret: PurchaseReturn, po?: Purchase): Blob {
  const pdf = new PdfDoc();
  header(pdf, 'DEBIT NOTE', ret.returnNumber, pdfDate(ret.date || ret.createdAt), undefined, false);
  const againstNo = po ? purchaseBillNumber(po) : '';
  const extra = [againstNo ? `Against bill: ${againstNo}` : `Against PO: ${ret.poNumber}`, `Reason: ${ret.reason}`];
  if (ret.vehicleNumber) extra.push(`Vehicle / LR: ${ret.vehicleNumber}`);
  party(pdf, 'Supplier', po?.supplier || { name: ret.supplierName }, extra);
  noteTable(pdf, ret.lines);
  pdf.gap(10);
  pdf.totals([{ label: 'Debit note total', value: pdfMoney(ret.total), bold: true }]);
  footer(pdf, [ret.notes ? `Notes: ${ret.notes}` : '', 'Goods returned to the supplier. This amount is debited to the supplier.'].filter(Boolean));
  return pdf.toBlob();
}

// ---------------------------------------------------------------------------
// Customer statement, laid out like an accounting-software account statement:
// Date | Doc No. | Type | Particulars | Credit | Debit | Closing Balance.
// Bills list each item as "name   qty x rate   amount". Balances end in DB / CR.
// Long statements carry totals forward: "C/F -> On Page 2" and "B/F -> From Page 1".
// ---------------------------------------------------------------------------

/** The parts of a khata row (KhataEntry in customerKhata.ts) that the statement needs. */
export interface StatementSourceRow {
  kind: string;
  date: string;
  detail: string;
  subDetail?: string;
  billAmount: number | null;
  paidAmount: number | null;
  balanceAfter: number;
  sale?: Pick<Sale, 'invoiceNumber' | 'lines' | 'notes'>;
  salesReturn?: Pick<SalesReturn, 'returnNumber' | 'returnNo' | 'freeReturn' | 'invoiceNumber' | 'lines' | 'reason'>;
  paymentEntry?: { mode?: string; note?: string };
  paymentGroup?: { payment: { mode?: string; note?: string } }[];
  advance?: { mode?: string; note?: string };
  paymentAdvance?: { mode?: string; note?: string };
  paymentAdvances?: { mode?: string; note?: string }[];
  isOpening?: boolean;
}

interface LedgerItem {
  name: string;
  quantity: number;
  rate: number;
  discountPct: number;
  amount: number;
}

interface LedgerRow {
  date: string;
  docNo: string;
  type: string;
  account: string;
  notes: string[];
  items: LedgerItem[];
  credit: number;
  debit: number;
  balanceAfter: number;
}

const MODE_ACCOUNT: Record<string, { type: string; account: string }> = {
  cash: { type: 'CRct', account: 'Cash Account' },
  upi: { type: 'BRct', account: 'Bank Account' },
  bank: { type: 'BRct', account: 'Bank Account' },
  cheque: { type: 'BRct', account: 'Bank Account' },
  other: { type: 'BRct', account: 'Bank Account' },
};

function statementMode(r: StatementSourceRow): string {
  const m =
    r.paymentEntry?.mode ||
    r.paymentGroup?.[0]?.payment.mode ||
    r.advance?.mode ||
    r.paymentAdvance?.mode ||
    r.paymentAdvances?.[0]?.mode ||
    /\b(cash|upi|bank|cheque|other)\b/i.exec(r.detail || '')?.[1] ||
    '';
  return m.toLowerCase();
}

function ledgerItems(lines?: { itemName: string; quantity: number; rate: number; discountPct?: number; amount?: number }[]): LedgerItem[] {
  return (lines || []).map((l) => {
    const quantity = Number(l.quantity) || 0;
    const rate = Number(l.rate) || 0;
    const discountPct = Number(l.discountPct) || 0;
    const amount = typeof l.amount === 'number' ? l.amount : quantity * rate * (1 - discountPct / 100);
    return { name: l.itemName, quantity, rate, discountPct, amount };
  });
}

function toLedgerRow(r: StatementSourceRow, ref: (text: string) => string): LedgerRow | null {
  const base: LedgerRow = {
    date: r.date,
    docNo: '',
    type: '',
    account: r.detail,
    notes: [],
    items: [],
    credit: r.paidAmount && r.paidAmount > 0 ? r.paidAmount : 0,
    debit: r.billAmount && r.billAmount > 0 ? r.billAmount : 0,
    balanceAfter: r.balanceAfter,
  };
  if (r.isOpening) return { ...base, date: '', account: 'Opening Balance' };
  const pay = MODE_ACCOUNT[statementMode(r)] || { type: 'BRct', account: 'Bank Account' };
  switch (r.kind) {
    case 'advance_use':
      return null; // no money moves here: the advance was credited when it was received
    case 'bill':
      return { ...base, docNo: r.sale ? saleBillNumber(r.sale) : '', type: 'Sale', account: 'Sales A/c.', items: ledgerItems(r.sale?.lines) };
    case 'return': {
      const ret = r.salesReturn;
      const isFree = Boolean(ret && (ret.freeReturn || !ret.invoiceNumber));
      return {
        ...base,
        docNo: isFree ? (ret?.returnNo?.trim() || '') : (ret?.returnNumber || ''),
        type: isFree ? 'Return' : 'SRet',
        account: 'Sales Return',
        notes: ret
          ? isFree
            ? ret.reason
              ? [ret.reason]
              : []
            : [ref(`Against ${ret.invoiceNumber}${ret.reason ? ` · ${ret.reason}` : ''}`)]
          : r.subDetail
          ? [ref(r.subDetail)]
          : [],
        items: ledgerItems(ret?.lines),
      };
    }
    case 'payment':
      return { ...base, type: pay.type, account: pay.account, notes: [] };
    case 'advance':
      return { ...base, type: pay.type, account: pay.account, notes: [] };
    case 'refund':
      return { ...base, type: 'Pymt', account: pay.account, notes: [ref(`Refund${r.subDetail ? ` against ${r.subDetail}` : ''}`)] };
    default:
      return { ...base, account: ref(r.detail), notes: r.subDetail ? [ref(r.subDetail)] : [] };
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const dmy = (iso: string) => {
  const d = new Date(iso && iso.length === 10 ? `${iso}T00:00:00` : iso);
  return isNaN(d.getTime()) ? '' : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
};
const ledgerAmount = (n: number) => (n ? pdfMoney(n).replace('Rs. ', '') : '');
const ledgerBalance = (n: number) => {
  const a = pdfMoney(Math.abs(n)).replace('Rs. ', '');
  return n > 0.009 ? `${a} DB` : n < -0.009 ? `${a} CR` : '0.00';
};
const ledgerNum = (n: number) =>
  n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const ledgerQty = (q: number) => q.toLocaleString('en-IN', { maximumFractionDigits: 3 });

function ledgerWrap(text: string, size: number, maxWidth: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  const pushOversized = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      const next = chunk + ch;
      if (!chunk || textWidth(next, size) <= maxWidth) chunk = next;
      else {
        out.push(chunk);
        chunk = ch;
      }
    }
    if (chunk) cur = chunk;
  };
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (textWidth(test, size) <= maxWidth) {
      cur = test;
    } else if (!cur) {
      pushOversized(w);
    } else {
      out.push(cur);
      if (textWidth(w, size) <= maxWidth) cur = w;
      else {
        cur = '';
        pushOversized(w);
      }
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

export interface StatementDateRange {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
}

export function statementDayKey(iso?: string | null): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatDmyShort(iso?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return iso || '';
  return `${Number(m[3])}/${Number(m[2])}/${m[1].slice(-2)}`;
}

export function defaultStatementRange(todayIso: string): StatementDateRange {
  const [y, m] = todayIso.split('-').map(Number);
  const fyStartYear = m >= 4 ? y : y - 1;
  return { from: `${fyStartYear}-04-01`, to: todayIso };
}

export function statementQuickRanges(
  todayIso: string,
  entryDates: (string | undefined | null)[]
): {
  thisMonth: StatementDateRange;
  lastMonth: StatementDateRange;
  thisYear: StatementDateRange;
  all: StatementDateRange;
} {
  const [y, m] = todayIso.split('-').map(Number);
  const thisMonth: StatementDateRange = {
    from: `${y}-${pad2(m)}-01`,
    to: todayIso,
  };
  const lastEnd = new Date(y, m - 1, 0);
  const lastMonth: StatementDateRange = {
    from: `${lastEnd.getFullYear()}-${pad2(lastEnd.getMonth() + 1)}-01`,
    to: `${lastEnd.getFullYear()}-${pad2(lastEnd.getMonth() + 1)}-${pad2(lastEnd.getDate())}`,
  };
  const thisYear = defaultStatementRange(todayIso);
  let earliest = '';
  for (const d of entryDates) {
    const k = statementDayKey(d);
    if (k && (!earliest || k < earliest)) earliest = k;
  }
  const all: StatementDateRange = {
    from: earliest ? (earliest <= todayIso ? earliest : todayIso) : todayIso,
    to: todayIso,
  };
  return { thisMonth, lastMonth, thisYear, all };
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

function filterLedgerRowsByRange(rawRows: LedgerRow[], dateRange?: StatementDateRange): LedgerRow[] {
  if (!dateRange) return rawRows;
  const { from, to } = dateRange;
  const openingRows: LedgerRow[] = [];
  const datedRows: LedgerRow[] = [];
  let firstDatedKey = '';
  for (const r of rawRows) {
    const k = statementDayKey(r.date);
    if (!k) {
      openingRows.push(r);
    } else {
      datedRows.push(r);
      if (!firstDatedKey || k < firstDatedKey) firstDatedKey = k;
    }
  }
  const initialOpening = r2(openingRows.reduce((acc, r) => acc + r.debit - r.credit, 0));

  if (firstDatedKey && from > firstDatedKey) {
    let beforeNet = initialOpening;
    const inRange: LedgerRow[] = [];
    for (const r of datedRows) {
      const k = statementDayKey(r.date);
      if (k < from) beforeNet = r2(beforeNet + r.debit - r.credit);
      else if (k <= to) inRange.push(r);
    }
    const openingRow: LedgerRow = {
      date: '',
      docNo: '',
      type: '',
      account: 'Opening Balance',
      notes: [],
      items: [],
      credit: 0,
      debit: 0,
      balanceAfter: beforeNet,
    };
    let running = beforeNet;
    const mapped = inRange.map((r) => {
      running = r2(running + r.debit - r.credit);
      return { ...r, balanceAfter: running };
    });
    return [openingRow, ...mapped];
  }

  let running = initialOpening;
  const inRange = datedRows
    .filter((r) => {
      const k = statementDayKey(r.date);
      return k >= from && k <= to;
    })
    .map((r) => {
      running = r2(running + r.debit - r.credit);
      return { ...r, balanceAfter: running };
    });
  return [...openingRows, ...inRange];
}

export function customerStatementPdf(params: {
  customerName: string;
  /** Khata rows in the same order as on screen: oldest first. */
  rows: StatementSourceRow[];
  dateRange?: StatementDateRange;
}): Blob {
  // Customers see their own bill no. ("1196"), not the app's number (INV-2026-0044).
  const ref = billRefMapper(params.rows.map((r) => r.sale).filter((s): s is Pick<Sale, 'invoiceNumber' | 'lines' | 'notes'> => Boolean(s)));
  const rows = params.rows.map((r) => toLedgerRow(r, (t) => ref(t, 'words'))).filter((r): r is LedgerRow => r !== null);
  return ledgerStatementPdf(params.customerName, rows, params.dateRange);
}

/** One line of a supplier statement. Purchases are Credit (you owe more), payments and returns are Debit. */
export interface SupplierStatementRow {
  date: string; // YYYY-MM-DD or ISO; empty for the opening balance
  docNo: string; // supplier's own bill no.
  type: string; // Purc, Pymt, PRet, Rcpt
  account: string;
  notes: string[];
  items: { name: string; quantity: number; rate: number; amount: number }[];
  credit: number;
  debit: number;
  /** Running balance, + = you owe the supplier */
  owed: number;
}

export function supplierStatementPdf(params: {
  supplierName: string;
  rows: SupplierStatementRow[];
  dateRange?: StatementDateRange;
}): Blob {
  const rows: LedgerRow[] = params.rows.map((r) => ({
    date: r.date,
    docNo: r.docNo,
    type: r.type,
    account: r.account,
    notes: r.notes,
    items: r.items.map((i) => ({ ...i, discountPct: 0 })),
    credit: r.credit,
    debit: r.debit,
    balanceAfter: -r.owed, // shown as CR when you owe the supplier
  }));
  return ledgerStatementPdf(params.supplierName, rows, params.dateRange);
}

export interface CombinedRideInput {
  id: string;
  rideDate: string; // YYYY-MM-DD
  status: string;
  charge: number;
  stops?: { transportName: string; parcels: number }[];
  createdAt?: string;
}

export interface CombinedDriverPaymentInput {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  mode?: string;
  note?: string;
  createdAt?: string;
}

export interface CombinedStaffEntryInput {
  id: string;
  kind: 'salary' | 'work' | 'advance' | 'payment';
  date: string; // YYYY-MM-DD
  amount: number;
  month?: string;
  mode?: string;
  note?: string;
  items?: { itemName: string; qty: number; rate: number }[];
  lines?: { name: string; qty: number; rate: number; amount?: number }[];
  createdAt?: string;
}

export interface CombinedStatementInput {
  partyName: string;
  customerRows?: StatementSourceRow[];
  supplierRows?: SupplierStatementRow[];
  driverRides?: CombinedRideInput[];
  driverPayments?: CombinedDriverPaymentInput[];
  staffEntries?: CombinedStaffEntryInput[];
  dateRange?: StatementDateRange;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatYmShort(ym?: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  if (!m) return ym || '';
  const idx = Number(m[2]) - 1;
  return `${MONTH_SHORT[idx] || m[2]} ${m[1]}`;
}

function accountWordForMode(mode?: string): string {
  return (mode || 'cash').toLowerCase() === 'cash' ? 'Cash Account' : 'Bank Account';
}

/**
 * Builds unified LedgerRows across any combination of Customer, Supplier, Driver, and Staff
 * in one chronological ledger.
 * Sign convention matches ledgerStatementPdf:
 *   running = running + debit - credit
 *   + (DB) = they owe you, - (CR) = you owe them.
 */
export function buildCombinedLedgerRows(input: Omit<CombinedStatementInput, 'partyName' | 'dateRange'>): LedgerRow[] {
  let openingNet = 0;
  const dated: { sortKey: string; order: number; row: LedgerRow }[] = [];
  let seq = 0;

  // 1. Customer rows
  if (input.customerRows && input.customerRows.length > 0) {
    const ref = billRefMapper(
      input.customerRows
        .map((r) => r.sale)
        .filter((s): s is Pick<Sale, 'invoiceNumber' | 'lines' | 'notes'> => Boolean(s))
    );
    for (const src of input.customerRows) {
      const lr = toLedgerRow(src, (t) => ref(t, 'words'));
      if (!lr) continue;
      const dk = statementDayKey(lr.date);
      if (!dk) {
        openingNet = r2(openingNet + lr.debit - lr.credit);
      } else {
        const subRank = lr.type === 'Sale' ? '1' : lr.type === 'SRet' ? '3' : '2';
        dated.push({ sortKey: `${dk}|${subRank}`, order: seq++, row: lr });
      }
    }
  }

  // 2. Supplier rows
  if (input.supplierRows && input.supplierRows.length > 0) {
    for (const sr of input.supplierRows) {
      const lr: LedgerRow = {
        date: sr.date,
        docNo: sr.docNo,
        type: sr.type,
        account: sr.account,
        notes: sr.notes,
        items: sr.items.map((i) => ({ ...i, discountPct: 0 })),
        credit: r2(sr.credit),
        debit: r2(sr.debit),
        balanceAfter: 0,
      };
      const dk = statementDayKey(lr.date);
      if (!dk) {
        openingNet = r2(openingNet + lr.debit - lr.credit);
      } else {
        const subRank = lr.type === 'Purc' ? '1' : lr.type === 'PRet' ? '3' : '2';
        dated.push({ sortKey: `${dk}|${subRank}`, order: seq++, row: lr });
      }
    }
  }

  // 3. Driver rides (approved only) + payments
  if (input.driverRides && input.driverRides.length > 0) {
    for (const ride of input.driverRides) {
      if (ride.status !== 'approved') continue;
      const amt = r2(ride.charge);
      if (amt <= 0) continue;
      const dk = statementDayKey(ride.rideDate);
      const stopsText = (ride.stops || [])
        .map((s) => `${s.transportName} (${s.parcels})`)
        .join(', ');
      dated.push({
        sortKey: `${dk}|1`,
        order: seq++,
        row: {
          date: ride.rideDate,
          docNo: '',
          type: 'Ride',
          account: 'Ride',
          notes: stopsText ? [stopsText] : [],
          items: [],
          credit: amt,
          debit: 0,
          balanceAfter: 0,
        },
      });
    }
  }

  if (input.driverPayments && input.driverPayments.length > 0) {
    for (const pay of input.driverPayments) {
      const amt = r2(pay.amount);
      if (amt <= 0) continue;
      const dk = statementDayKey(pay.date);
      dated.push({
        sortKey: `${dk}|2`,
        order: seq++,
        row: {
          date: pay.date,
          docNo: '',
          type: 'Pymt',
          account: accountWordForMode(pay.mode),
          notes: [pay.note ? `Driver · ${pay.note}` : 'Driver payment'],
          items: [],
          credit: 0,
          debit: amt,
          balanceAfter: 0,
        },
      });
    }
  }

  // 4. Staff entries
  if (input.staffEntries && input.staffEntries.length > 0) {
    for (const e of input.staffEntries) {
      const amt = r2(e.amount);
      if (amt <= 0) continue;
      const dk = statementDayKey(e.date);
      if (e.kind === 'salary') {
        const notes = [e.month ? formatYmShort(e.month) : '', e.note || ''].filter(Boolean);
        dated.push({
          sortKey: `${dk}|1`,
          order: seq++,
          row: {
            date: e.date,
            docNo: '',
            type: 'Sal',
            account: 'Salary',
            notes,
            items: [],
            credit: amt,
            debit: 0,
            balanceAfter: 0,
          },
        });
      } else if (e.kind === 'work') {
        const items: LedgerItem[] =
          e.items && e.items.length > 0
            ? e.items.map((it) => ({
                name: it.itemName,
                quantity: it.qty,
                rate: it.rate,
                discountPct: 0,
                amount: r2(it.qty * it.rate),
              }))
            : (e.lines || []).map((ln) => ({
                name: ln.name,
                quantity: ln.qty,
                rate: ln.rate,
                discountPct: 0,
                amount: r2(ln.amount ?? ln.qty * ln.rate),
              }));
        dated.push({
          sortKey: `${dk}|1`,
          order: seq++,
          row: {
            date: e.date,
            docNo: '',
            type: 'Work',
            account: 'Piece Work',
            notes: e.note ? [e.note] : [],
            items,
            credit: amt,
            debit: 0,
            balanceAfter: 0,
          },
        });
      } else {
        const kindLabel = e.kind === 'advance' ? 'Staff advance' : 'Staff salary paid';
        dated.push({
          sortKey: `${dk}|2`,
          order: seq++,
          row: {
            date: e.date,
            docNo: '',
            type: 'Pymt',
            account: accountWordForMode(e.mode),
            notes: [e.note ? `${kindLabel} · ${e.note}` : kindLabel],
            items: [],
            credit: 0,
            debit: amt,
            balanceAfter: 0,
          },
        });
      }
    }
  }

  dated.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.order - b.order);

  const out: LedgerRow[] = [];
  let running = 0;

  if (Math.abs(openingNet) > 0.009) {
    running = openingNet;
    out.push({
      date: '',
      docNo: '',
      type: '',
      account: 'Opening Balance',
      notes: [],
      items: [],
      credit: openingNet < 0 ? r2(-openingNet) : 0,
      debit: openingNet > 0 ? r2(openingNet) : 0,
      balanceAfter: running,
    });
  }

  for (const item of dated) {
    running = r2(running + item.row.debit - item.row.credit);
    out.push({ ...item.row, balanceAfter: running });
  }

  return out;
}

export function combinedStatementPdf(params: CombinedStatementInput): Blob {
  const rows = buildCombinedLedgerRows(params);
  return ledgerStatementPdf(params.partyName, rows, params.dateRange);
}

function ledgerStatementPdf(customerName: string, rawRows: LedgerRow[], dateRange?: StatementDateRange): Blob {
  const rows = filterLedgerRowsByRange(rawRows, dateRange);
  const params = { customerName };
  const pdf = new PdfDoc();
  pdf.pageNumbers = false; // "Page : n" is printed at the top of each page instead

  const SIZE = 8.5;
  const ITEM = 8;
  const LH = 10.2;
  const ENTRY_GAP = 3.5;
  const L = pdf.left;
  const x = { date: L, doc: L + 50, type: L + 114, part: L + 146 };
  const balR = pdf.right; // right edge of Closing Balance
  const debitR = balR - 74; // right edge of Debit
  const creditR = debitR - 60; // right edge of Credit
  const partR = creditR - 60; // right edge of Particulars
  const partW = partR - x.part - 6;
  const labelR = partR - 8; // right edge of the "C/F", "B/F" and "Total" labels

  const itemMidText = (it: LedgerItem) =>
    it.rate
      ? `${ledgerQty(it.quantity)} x ${ledgerNum(it.rate)}${it.discountPct ? ` -${it.discountPct}%` : ''}`
      : `${ledgerQty(it.quantity)} x FREE`;
  const itemAmtText = (it: LedgerItem) => (it.rate ? ledgerNum(it.amount) : '-');

  const partLeft = x.part + 2;
  const partMaxW = partR - 4 - partLeft;
  let maxNameW = 0;
  let maxMidW = 0;
  let maxAmtW = 0;
  for (const r of rows) {
    for (const it of r.items) {
      maxNameW = Math.max(maxNameW, textWidth(it.name, ITEM));
      maxMidW = Math.max(maxMidW, textWidth(itemMidText(it), ITEM));
      maxAmtW = Math.max(maxAmtW, textWidth(itemAmtText(it), ITEM));
    }
  }
  const availForName = partMaxW - 12 - maxMidW - 12 - maxAmtW;
  const itemGap = availForName >= 45 ? 12 : Math.max(6, Math.floor((partMaxW - 45 - maxMidW - maxAmtW) / 2));
  const maxNameAllowed = Math.max(40, partMaxW - itemGap * 2 - maxMidW - maxAmtW);
  const nameW = Math.min(maxNameW, maxNameAllowed);
  const midX = partLeft + nameW + itemGap;
  const amtR = Math.min(partR - 4, midX + maxMidW + itemGap + maxAmtW);

  const today = dmy(new Date().toISOString());
  const times = rows.map((r) => new Date(r.date && r.date.length === 10 ? `${r.date}T00:00:00` : r.date).getTime()).filter((t) => !isNaN(t));
  const fromLine = dateRange
    ? `From ${dmy(dateRange.from)} To ${dmy(dateRange.to)}`
    : times.length
    ? `From ${dmy(new Date(Math.min(...times)).toISOString())} To ${today}`
    : `As on ${today}`;

  let creditSoFar = 0;
  let debitSoFar = 0;

  const pageHeader = () => {
    pdf.text(L, pdf.y + 9, `Account Statement For ${params.customerName}`, 9.5, { bold: true });
    pdf.text(L, pdf.y + 22, fromLine, 9);
    pdf.text(pdf.right, pdf.y + 22, `Page : ${pdf.pages.length}`, 9, { align: 'right' });
    pdf.y += 28;
    pdf.line(L, pdf.y, pdf.right, pdf.y, 1, false);
    const hy = pdf.y + 11;
    pdf.text(x.date + 2, hy, 'Date', SIZE, { bold: true });
    pdf.text(x.doc + 2, hy, 'Doc No.', SIZE, { bold: true });
    pdf.text(x.type + 2, hy, 'Type', SIZE, { bold: true });
    pdf.text(x.part + 2, hy, 'Particulars', SIZE, { bold: true });
    pdf.text(creditR - 2, hy, 'Credit', SIZE, { bold: true, align: 'right' });
    pdf.text(debitR - 2, hy, 'Debit', SIZE, { bold: true, align: 'right' });
    pdf.text(balR - 2, hy, 'Closing Balance', SIZE, { bold: true, align: 'right' });
    pdf.y += 15;
    pdf.line(L, pdf.y, pdf.right, pdf.y, 0.8, false);
    pdf.y += 5;
  };

  const totalsLine = (label: string, bold = false, closing?: string) => {
    pdf.line(partR, pdf.y, closing ? balR : debitR, pdf.y, 0.6, false);
    const by = pdf.y + 11;
    pdf.text(labelR, by, label, SIZE, { bold, align: 'right' });
    pdf.text(creditR - 2, by, ledgerAmount(creditSoFar) || '0.00', SIZE, { bold, align: 'right' });
    pdf.text(debitR - 2, by, ledgerAmount(debitSoFar) || '0.00', SIZE, { bold, align: 'right' });
    if (closing) pdf.text(balR - 2, by, closing, SIZE, { bold, align: 'right' });
    pdf.y += 17;
  };

  const nextPage = () => {
    const page = pdf.pages.length;
    totalsLine(`C/F -> On Page ${page + 1}`);
    pdf.newPage();
    pageHeader();
    pdf.text(labelR, pdf.y + 9, `B/F -> From Page ${page}`, SIZE, { align: 'right' });
    pdf.text(creditR - 2, pdf.y + 9, ledgerAmount(creditSoFar) || '0.00', SIZE, { align: 'right' });
    pdf.text(debitR - 2, pdf.y + 9, ledgerAmount(debitSoFar) || '0.00', SIZE, { align: 'right' });
    pdf.y += 17;
  };

  pageHeader();

  for (const r of rows) {
    // Particulars: account line, notes, then one line per item: name, "qty x rate" and amount.
    const lines: { text: string; size: number; mid?: string; right?: string }[] = [];
    ledgerWrap(r.account, SIZE, partW).forEach((t) => lines.push({ text: t, size: SIZE }));
    for (const n of r.notes) ledgerWrap(n, SIZE, partW).forEach((t) => lines.push({ text: t, size: SIZE }));
    for (const it of r.items) {
      const mid = itemMidText(it);
      const amount = itemAmtText(it);
      ledgerWrap(it.name, ITEM, nameW).forEach((t, k) =>
        lines.push(k === 0 ? { text: t, size: ITEM, mid, right: amount } : { text: t, size: ITEM })
      );
    }
    const h = lines.length * LH + ENTRY_GAP;
    if (pdf.y + h + 22 > pdf.bottom) nextPage();

    const by = pdf.y + SIZE;
    pdf.text(x.date + 2, by, dmy(r.date), SIZE);
    if (r.docNo) pdf.text(x.doc + 2, by, r.docNo, SIZE);
    pdf.text(x.type + 2, by, r.type, SIZE);
    if (r.credit) pdf.text(creditR - 2, by, ledgerAmount(r.credit), SIZE, { align: 'right' });
    if (r.debit) pdf.text(debitR - 2, by, ledgerAmount(r.debit), SIZE, { align: 'right' });
    pdf.text(balR - 2, by, ledgerBalance(r.balanceAfter), SIZE, { align: 'right' });
    lines.forEach((ln, k) => {
      const ly = by + k * LH;
      pdf.text(partLeft, ly, ln.text, ln.size);
      if (ln.mid) pdf.text(midX, ly, ln.mid, ln.size);
      if (ln.right) pdf.text(amtR, ly, ln.right, ln.size, { align: 'right' });
    });
    creditSoFar += r.credit;
    debitSoFar += r.debit;
    pdf.y += h;
  }

  if (pdf.y + 40 > pdf.bottom) nextPage();
  pdf.y += 2;
  const closing = rows.length ? rows[rows.length - 1].balanceAfter : 0;
  totalsLine('Total', true, ledgerBalance(closing));
  return pdf.toBlob();
}

