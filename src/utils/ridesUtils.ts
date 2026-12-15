// Asia/Kolkata (IST) date helpers, driver monthly statement builder,
// WhatsApp share text, and PDF generator for the Rides feature.

import { Timestamp } from 'firebase/firestore';
import { DriverPayment, DriverPaymentMode, Ride, RideDaysBack, RideStop } from '../types/inventory';
import { PdfDoc, pdfMoney, textWidth } from './tradePdf';

const IST_TZ = 'Asia/Kolkata';
const BUSINESS = 'Power Track Industries (PTI)';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_LONG = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export const DEFAULT_DRIVER_DAYS_BACK: RideDaysBack = 2;
export const RIDE_DAYS_BACK_OPTIONS: RideDaysBack[] = [1, 2, 3, 7];

export function normalizeRideDaysBack(val: any): RideDaysBack {
  if (val === 1 || val === 2 || val === 3 || val === 7) return val;
  return DEFAULT_DRIVER_DAYS_BACK;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Convert a Date into YYYY-MM-DD in Asia/Kolkata regardless of device timezone. */
export function toISTDateISO(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

/** Today's date in India time ("YYYY-MM-DD"). */
export function istTodayISO(now: Date = new Date()): string {
  return toISTDateISO(now);
}

/** Shift a "YYYY-MM-DD" calendar date by deltaDays (positive or negative). */
export function shiftDateISO(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d + deltaDays);
  const dt = new Date(utc);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function istYesterdayISO(now: Date = new Date()): string {
  return shiftDateISO(istTodayISO(now), -1);
}

export function istDayBeforeYesterdayISO(now: Date = new Date()): string {
  return shiftDateISO(istTodayISO(now), -2);
}

/** Oldest calendar date (YYYY-MM-DD) a driver is allowed to pick for driverDaysBack (1=today, 2=yesterday, ...). */
export function driverWindowStartISO(daysBack: RideDaysBack, now: Date = new Date()): string {
  const days = normalizeRideDaysBack(daysBack);
  return shiftDateISO(istTodayISO(now), -(days - 1));
}

/** Day before the oldest allowed date (YYYY-MM-DD), used for the lock notice. */
export function driverWindowCutoffISO(daysBack: RideDaysBack, now: Date = new Date()): string {
  const days = normalizeRideDaysBack(daysBack);
  return shiftDateISO(istTodayISO(now), -days);
}

/** True when yyyyMmDd falls inside [today - (daysBack - 1), today] in India time. */
export function isDateInDriverWindow(
  yyyyMmDd: string,
  daysBack: RideDaysBack,
  now: Date = new Date()
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return false;
  const today = istTodayISO(now);
  const start = driverWindowStartISO(daysBack, now);
  return yyyyMmDd >= start && yyyyMmDd <= today;
}

/** Ordered list of selectable date buttons for the driver's Add/Edit ride screen. */
export function driverAllowedDateOptions(
  daysBack: RideDaysBack,
  now: Date = new Date()
): { iso: string; label: string; subLabel: string }[] {
  const days = normalizeRideDaysBack(daysBack);
  const today = istTodayISO(now);
  const out: { iso: string; label: string; subLabel: string }[] = [];
  for (let i = 0; i < days; i += 1) {
    const iso = shiftDateISO(today, -i);
    if (i === 0) {
      out.push({ iso, label: 'Today', subLabel: fmtDayMon(iso) });
    } else if (i === 1) {
      out.push({ iso, label: 'Yesterday', subLabel: fmtDayMon(iso) });
    } else {
      out.push({ iso, label: fmtDayMon(iso), subLabel: fmtWeekdayShort(iso) });
    }
  }
  return out;
}

/** Current month in India time ("YYYY-MM"). */
export function istCurrentMonth(now: Date = new Date()): string {
  return istTodayISO(now).slice(0, 7);
}

/** Previous calendar month ("YYYY-MM"). */
export function previousMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${pad2(m - 1)}`;
}

/** Last calendar day of "YYYY-MM" as "YYYY-MM-DD". */
export function lastDayOfMonthISO(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return `${ym}-28`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad2(m)}-${pad2(last)}`;
}

/** Monday of the current India week as "YYYY-MM-DD". */
export function istWeekStartISO(now: Date = new Date()): string {
  const today = istTodayISO(now);
  const [y, m, d] = today.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  const offsetToMonday = dow === 0 ? -6 : 1 - dow;
  return shiftDateISO(today, offsetToMonday);
}

/** Firestore Timestamp for 00:00:00 Asia/Kolkata on the given YYYY-MM-DD. */
export function istMidnightTimestamp(yyyyMmDd: string): Timestamp {
  return Timestamp.fromDate(new Date(`${yyyyMmDd}T00:00:00+05:30`));
}

/** Extract milliseconds from a Firestore Timestamp, { seconds }, ISO string, or Date. */
export function tsToMillis(ts: any): number {
  if (!ts) return 0;
  if (typeof ts?.toMillis === 'function') return ts.toMillis();
  if (typeof ts?.seconds === 'number') return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'string') {
    const t = Date.parse(ts);
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

/** "18-11-26" */
export function fmtDDMMYY(yyyyMmDd?: string): string {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return yyyyMmDd || '';
  const [y, m, d] = yyyyMmDd.split('-');
  return `${d}-${m}-${y.slice(-2)}`;
}

/** "18 Nov" */
export function fmtDayMon(yyyyMmDd?: string): string {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return yyyyMmDd || '';
  const [, m, d] = yyyyMmDd.split('-').map(Number);
  return `${d} ${MONTH_SHORT[(m || 1) - 1] || ''}`;
}

/** "18 Nov 2026" */
export function fmtDayMonYear(yyyyMmDd?: string): string {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return yyyyMmDd || '';
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return `${d} ${MONTH_SHORT[(m || 1) - 1] || ''} ${y}`;
}

/** "Sun" */
export function fmtWeekdayShort(yyyyMmDd?: string): string {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return '';
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return WEEKDAY_SHORT[dow] || '';
}

/** "Sun, 13 Dec" */
export function fmtWeekdayDayMon(yyyyMmDd?: string): string {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return yyyyMmDd || '';
  return `${fmtWeekdayShort(yyyyMmDd)}, ${fmtDayMon(yyyyMmDd)}`;
}

/** "Monday, 14 December 2026" */
export function fmtWeekdayFullDate(yyyyMmDd?: string): string {
  if (!yyyyMmDd || !/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return yyyyMmDd || '';
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAY_LONG[dow] || ''}, ${d} ${MONTH_LONG[(m || 1) - 1] || ''} ${y}`;
}

/** "Nov" */
export function fmtMonthShort(ym?: string): string {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [, m] = ym.split('-').map(Number);
  return MONTH_SHORT[(m || 1) - 1] || ym;
}

/** "Nov 2026" */
export function fmtMonthShortYear(ym?: string): string {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_SHORT[(m || 1) - 1] || ''} ${y}`;
}

/** "November" */
export function fmtMonthLong(ym?: string): string {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [, m] = ym.split('-').map(Number);
  return MONTH_LONG[(m || 1) - 1] || ym;
}

/** "November 2026" */
export function fmtMonthLongYear(ym?: string): string {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_LONG[(m || 1) - 1] || ''} ${y}`;
}

/** Format a Firestore Timestamp / Date / ISO string in IST: "18 Nov 2026, 2:15 PM". */
export function fmtTimestampIST(ts: any): string {
  const ms = tsToMillis(ts);
  if (!ms) return '—';
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(d);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return `${map.day} ${map.month} ${map.year}, ${map.hour}:${map.minute} ${(map.dayPeriod || '').toUpperCase()}`.trim();
}

export function fmtRupees(amount: number): string {
  const v = Math.round(Number(amount) || 0);
  const sign = v < 0 ? '-' : '';
  return `${sign}₹${Math.abs(v).toLocaleString('en-IN')}`;
}

/** Table cell money without ₹ sign so narrow mobile columns stay crisp. */
export function fmtTableRupees(amount: number): string {
  const v = Math.round(Number(amount) || 0);
  return v.toLocaleString('en-IN');
}

export function paymentModeLabel(mode: DriverPaymentMode | string): string {
  if (mode === 'upi') return 'UPI';
  if (mode === 'bank') return 'Bank';
  return 'Cash';
}

export function getDriverInitials(name: string): string {
  const words = (name || 'D').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'D';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function summarizeStops(stops: RideStop[]): { primary: string; secondary: string; totalParcels: number } {
  const list = Array.isArray(stops) ? stops : [];
  const totalParcels = list.reduce((sum, s) => sum + (Number(s.parcels) || 0), 0);
  if (list.length === 0) {
    return { primary: 'Ride', secondary: `${totalParcels} parcels`, totalParcels };
  }
  if (list.length === 1) {
    return {
      primary: list[0].transportName,
      secondary: `${totalParcels} ${totalParcels === 1 ? 'parcel' : 'parcels'}`,
      totalParcels,
    };
  }
  return {
    primary: `${list.length} transports`,
    secondary: list.map((s) => `${s.transportName} ${s.parcels}`).join(', '),
    totalParcels,
  };
}

/** Overall due for a driver across all time = approved rides − all payments. */
export function computeDriverDue(rides: Ride[], payments: DriverPayment[]): number {
  const earned = rides
    .filter((r) => r.status === 'approved')
    .reduce((sum, r) => sum + (Number(r.charge) || 0), 0);
  const paid = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  return Math.round(earned - paid);
}

// ---------------------------------------------------------------------------
// Monthly statement builder
// ---------------------------------------------------------------------------

export interface DriverStatementRow {
  id: string;
  kind: 'opening' | 'ride' | 'payment';
  date: string; // YYYY-MM-DD
  detail: string;
  subDetail: string;
  rideAmount: number | null;
  paidAmount: number | null;
  balanceAfter: number;
  ride?: Ride;
  payment?: DriverPayment;
}

export interface DriverStatement {
  month: string; // YYYY-MM
  prevMonth: string; // YYYY-MM
  lastDayISO: string; // YYYY-MM-DD
  availableMonths: string[]; // current month first, then earlier months with entries (desc)
  openingBalance: number;
  earned: number;
  paid: number;
  closingDue: number;
  paidInFullDate: string | null; // YYYY-MM-DD if closingDue <= 0 after a payment in this month
  rows: DriverStatementRow[];
  approvedRides: Ride[];
  monthPayments: DriverPayment[];
  waitingForOk: Ride[]; // all pending rides + rejected rides of selectedMonth
}

export function buildDriverStatement(
  rides: Ride[],
  payments: DriverPayment[],
  selectedMonth: string,
  now: Date = new Date()
): DriverStatement {
  const currentMonth = istCurrentMonth(now);
  const monthSet = new Set<string>([currentMonth]);
  for (const r of rides) {
    if (r.month && /^\d{4}-\d{2}$/.test(r.month) && r.month <= currentMonth) {
      monthSet.add(r.month);
    }
  }
  for (const p of payments) {
    if (p.month && /^\d{4}-\d{2}$/.test(p.month) && p.month <= currentMonth) {
      monthSet.add(p.month);
    }
  }
  const availableMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));

  const month = selectedMonth || currentMonth;
  const prevMonth = previousMonth(month);
  const lastDayISO = lastDayOfMonthISO(month);

  // Opening balance = everything strictly before selectedMonth (approved rides − payments)
  const priorEarned = rides
    .filter((r) => r.status === 'approved' && r.month < month)
    .reduce((sum, r) => sum + (Number(r.charge) || 0), 0);
  const priorPaid = payments
    .filter((p) => p.month < month)
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const openingBalance = Math.round(priorEarned - priorPaid);

  const approvedRides = rides
    .filter((r) => r.status === 'approved' && r.month === month)
    .sort((a, b) => a.rideDate.localeCompare(b.rideDate) || tsToMillis(a.addedAt) - tsToMillis(b.addedAt));

  const monthPayments = payments
    .filter((p) => p.month === month)
    .sort((a, b) => a.date.localeCompare(b.date) || tsToMillis(a.createdAt) - tsToMillis(b.createdAt));

  const earned = Math.round(approvedRides.reduce((sum, r) => sum + (Number(r.charge) || 0), 0));
  const paid = Math.round(monthPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));

  type RawEntry =
    | { kind: 'ride'; sortDate: string; order: 0; ts: number; ride: Ride }
    | { kind: 'payment'; sortDate: string; order: 1; ts: number; payment: DriverPayment };

  const chronological: RawEntry[] = [
    ...approvedRides.map((ride) => ({
      kind: 'ride' as const,
      sortDate: ride.rideDate,
      order: 0 as const,
      ts: tsToMillis(ride.addedAt),
      ride,
    })),
    ...monthPayments.map((payment) => ({
      kind: 'payment' as const,
      sortDate: payment.date,
      order: 1 as const,
      ts: tsToMillis(payment.createdAt),
      payment,
    })),
  ].sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.order - b.order || a.ts - b.ts);

  let running = openingBalance;
  const rows: DriverStatementRow[] = [
    {
      id: `opening-${month}`,
      kind: 'opening',
      date: `${month}-01`,
      detail: 'Opening balance',
      subDetail:
        openingBalance === 0
          ? `${fmtMonthLong(prevMonth)} paid in full`
          : `Carried from ${fmtMonthLong(prevMonth)}`,
      rideAmount: null,
      paidAmount: null,
      balanceAfter: running,
    },
  ];

  for (const item of chronological) {
    if (item.kind === 'ride') {
      const r = item.ride;
      const summary = summarizeStops(r.stops);
      running = Math.round(running + (Number(r.charge) || 0));
      rows.push({
        id: `ride-${r.id}`,
        kind: 'ride',
        date: r.rideDate,
        detail: summary.primary,
        subDetail: summary.secondary,
        rideAmount: Math.round(Number(r.charge) || 0),
        paidAmount: null,
        balanceAfter: running,
        ride: r,
      });
    } else {
      const p = item.payment;
      running = Math.round(running - (Number(p.amount) || 0));
      rows.push({
        id: `pay-${p.id}`,
        kind: 'payment',
        date: p.date,
        detail: p.type === 'advance' ? 'Advance' : `Payment for ${fmtMonthLong(p.month)}`,
        subDetail: paymentModeLabel(p.mode),
        rideAmount: null,
        paidAmount: Math.round(Number(p.amount) || 0),
        balanceAfter: running,
        payment: p,
      });
    }
  }

  const closingDue = running;
  const paidInFullDate =
    closingDue <= 0 && monthPayments.length > 0
      ? monthPayments[monthPayments.length - 1].date
      : null;

  // Waiting for OK: all pending rides + rejected rides of the selected month
  const waitingForOk = rides
    .filter((r) => r.status === 'pending' || (r.status === 'rejected' && r.month === month))
    .sort((a, b) => {
      // Pending first, then rejected; newest first within each
      if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
      return b.rideDate.localeCompare(a.rideDate) || tsToMillis(b.addedAt) - tsToMillis(a.addedAt);
    });

  return {
    month,
    prevMonth,
    lastDayISO,
    availableMonths,
    openingBalance,
    earned,
    paid,
    closingDue,
    paidInFullDate,
    rows,
    approvedRides,
    monthPayments,
    waitingForOk,
  };
}

// ---------------------------------------------------------------------------
// WhatsApp share text
// ---------------------------------------------------------------------------

export function buildDriverWhatsAppText(driverName: string, statement: DriverStatement): string {
  const lines: string[] = [
    `*${driverName} — Rides Statement (${fmtMonthLongYear(statement.month)})*`,
    `Power Track`,
    ``,
    `Earned: ${fmtRupees(statement.earned)}`,
    `Paid: ${fmtRupees(statement.paid)}`,
    statement.closingDue > 0
      ? `Due: ${fmtRupees(statement.closingDue)}`
      : statement.paidInFullDate
      ? `Status: Paid in full on ${fmtDayMonYear(statement.paidInFullDate)}`
      : `Due: ₹0`,
  ];

  if (statement.openingBalance !== 0) {
    lines.splice(3, 0, `Opening: ${fmtRupees(statement.openingBalance)}`);
  }

  if (statement.approvedRides.length > 0) {
    lines.push('', 'Rides:');
    for (const r of statement.approvedRides) {
      const stopDesc =
        r.stops.length === 1
          ? `${r.stops[0].transportName} (${r.totalParcels}p)`
          : r.stops.map((s) => `${s.transportName} ${s.parcels}p`).join(', ');
      lines.push(`• ${fmtDayMon(r.rideDate)} — ${stopDesc} — ${fmtRupees(r.charge)}`);
    }
  }

  return lines.join('\n');
}

export function buildDriverWhatsAppUrl(driverName: string, statement: DriverStatement): string {
  return `https://wa.me/?text=${encodeURIComponent(buildDriverWhatsAppText(driverName, statement))}`;
}

// ---------------------------------------------------------------------------
// Driver Statement PDF (reuses PdfDoc in the same style as customerStatementPdf)
// ---------------------------------------------------------------------------

function wrapText(text: string, size: number, maxWidth: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (!cur || textWidth(test, size) <= maxWidth) cur = test;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

const pdfWholeMoney = (n: number) =>
  Math.round(Number(n) || 0).toLocaleString('en-IN');

export function driverStatementPdf(driverName: string, statement: DriverStatement): Blob {
  const pdf = new PdfDoc();
  pdf.pageNumbers = false;

  const SIZE = 8.5;
  const SUB = 7.8;
  const LH = SIZE + 3.5;
  const L = pdf.left;

  const balR = pdf.right;
  const paidR = balR - 76;
  const rideR = paidR - 68;
  const detailR = rideR - 68;
  const xDate = L;
  const xDetail = L + 58;
  const detailW = detailR - xDetail - 6;

  const pageHeader = () => {
    pdf.text(L, pdf.y + 11, BUSINESS, 12, { bold: true });
    pdf.text(pdf.right, pdf.y + 11, `Page : ${pdf.pages.length}`, 8.5, { align: 'right', gray: true });
    pdf.text(L, pdf.y + 25, `Ride Statement For ${driverName}`, 9.5, { bold: true });
    pdf.text(
      pdf.right,
      pdf.y + 25,
      `Month: ${fmtMonthLongYear(statement.month)}`,
      9,
      { align: 'right' }
    );
    pdf.y += 33;
    pdf.line(L, pdf.y, pdf.right, pdf.y, 1, false);
    const hy = pdf.y + 11;
    pdf.text(xDate + 2, hy, 'Date', SIZE, { bold: true });
    pdf.text(xDetail + 2, hy, 'Detail', SIZE, { bold: true });
    pdf.text(rideR - 2, hy, 'Ride (Rs.)', SIZE, { bold: true, align: 'right' });
    pdf.text(paidR - 2, hy, 'Paid (Rs.)', SIZE, { bold: true, align: 'right' });
    pdf.text(balR - 2, hy, 'Balance (Rs.)', SIZE, { bold: true, align: 'right' });
    pdf.y += 15;
    pdf.line(L, pdf.y, pdf.right, pdf.y, 0.8, false);
    pdf.y += 5;
  };

  let rideSoFar = 0;
  let paidSoFar = 0;

  const totalsLine = (label: string, bold = false, closing?: string) => {
    pdf.line(detailR, pdf.y, closing ? balR : paidR, pdf.y, 0.6, false);
    const by = pdf.y + 11;
    pdf.text(detailR - 8, by, label, SIZE, { bold, align: 'right' });
    pdf.text(rideR - 2, by, pdfWholeMoney(rideSoFar), SIZE, { bold, align: 'right' });
    pdf.text(paidR - 2, by, pdfWholeMoney(paidSoFar), SIZE, { bold, align: 'right' });
    if (closing) pdf.text(balR - 2, by, closing, SIZE, { bold, align: 'right' });
    pdf.y += 17;
  };

  const nextPage = () => {
    const page = pdf.pages.length;
    totalsLine(`C/F -> On Page ${page + 1}`);
    pdf.newPage();
    pageHeader();
    pdf.text(detailR - 8, pdf.y + 9, `B/F -> From Page ${page}`, SIZE, { align: 'right' });
    pdf.text(rideR - 2, pdf.y + 9, pdfWholeMoney(rideSoFar), SIZE, { align: 'right' });
    pdf.text(paidR - 2, pdf.y + 9, pdfWholeMoney(paidSoFar), SIZE, { align: 'right' });
    pdf.y += 17;
  };

  pageHeader();

  for (const row of statement.rows) {
    const lines: { text: string; size: number; gray?: boolean }[] = [];
    wrapText(row.detail, SIZE, detailW).forEach((t) => lines.push({ text: t, size: SIZE }));
    if (row.subDetail) {
      wrapText(row.subDetail, SUB, detailW).forEach((t) =>
        lines.push({ text: t, size: SUB, gray: true })
      );
    }
    if (row.kind === 'payment' && row.payment?.note) {
      wrapText(`Note: ${row.payment.note}`, SUB, detailW).forEach((t) =>
        lines.push({ text: t, size: SUB, gray: true })
      );
    }

    const h = lines.length * LH + 7;
    if (pdf.y + h + 30 > pdf.bottom) nextPage();

    const by = pdf.y + SIZE;
    pdf.text(xDate + 2, by, row.kind === 'opening' ? '' : fmtDDMMYY(row.date), SIZE);
    if (row.rideAmount !== null && row.rideAmount > 0) {
      pdf.text(rideR - 2, by, pdfWholeMoney(row.rideAmount), SIZE, { align: 'right' });
    } else {
      pdf.text(rideR - 2, by, '-', SIZE, { align: 'right', gray: true });
    }
    if (row.paidAmount !== null && row.paidAmount > 0) {
      pdf.text(paidR - 2, by, pdfWholeMoney(row.paidAmount), SIZE, { align: 'right' });
    } else {
      pdf.text(paidR - 2, by, '-', SIZE, { align: 'right', gray: true });
    }
    pdf.text(balR - 2, by, pdfWholeMoney(row.balanceAfter), SIZE, { align: 'right' });

    lines.forEach((ln, k) => {
      pdf.text(xDetail + 2, by + k * LH, ln.text, ln.size, { gray: ln.gray });
    });

    if (row.rideAmount) rideSoFar += row.rideAmount;
    if (row.paidAmount) paidSoFar += row.paidAmount;
    pdf.y += h;
  }

  if (pdf.y + 44 > pdf.bottom) nextPage();
  pdf.y += 2;
  totalsLine('Total', true, pdfMoney(statement.closingDue).replace('Rs. ', ''));

  pdf.gap(6);
  const footerText = statement.paidInFullDate
    ? `Paid in full on ${fmtDayMonYear(statement.paidInFullDate)}`
    : `To get on ${fmtDayMonYear(statement.lastDayISO)}: ${pdfMoney(statement.closingDue)}`;
  pdf.text(L, pdf.y + 10, footerText, 9, { bold: true });
  pdf.y += 18;
  pdf.text(
    L,
    pdf.y + 8,
    `Generated on ${fmtDayMonYear(istTodayISO())} · Power Track Rides`,
    8,
    { gray: true }
  );

  return pdf.toBlob();
}
