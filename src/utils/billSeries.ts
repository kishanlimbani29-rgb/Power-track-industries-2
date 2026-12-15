import { todayISODate } from './tradeMath';

export interface ParsedBillNumber {
  billNo: string;
  normalisedNo: string;
  isNumeric: boolean;
  numericValue: number | null;
}

/**
 * Financial year from 1 April to 31 March, e.g.:
 * - 2026-04-01 .. 2027-03-31 -> "2026-27"
 * - 2027-04-01 .. 2028-03-31 -> "2027-28"
 */
export function billFinancialYear(billDateISO?: string, fallbackISO?: string): string {
  const pickValidDay = (raw?: string): string => {
    const s = String(raw || '').trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  };
  const iso = pickValidDay(billDateISO) || pickValidDay(fallbackISO) || todayISODate();
  const [yStr, mStr] = iso.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return billFinancialYear(todayISODate());
  }
  const startYear = month >= 4 ? year : year - 1;
  const endTwoDigit = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endTwoDigit}`;
}

/**
 * Normalise a bill number:
 * - Only digits after trimming -> numeric, compared by integer value ("01285" === "1285")
 * - Any other non-empty text -> upper-cased text with "/" replaced by "-", never moves the series
 */
export function parseBillNumber(raw?: string | null): ParsedBillNumber | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) {
      return {
        billNo: trimmed,
        normalisedNo: String(num),
        isNumeric: true,
        numericValue: num,
      };
    }
  }

  return {
    billNo: trimmed,
    normalisedNo: trimmed.toUpperCase().replace(/\//g, '-'),
    isNumeric: false,
    numericValue: null,
  };
}

export function billNumberDocId(fy: string, rawBillNo?: string | null): string | null {
  const parsed = parseBillNumber(rawBillNo);
  if (!parsed || !fy) return null;
  return `${fy}_${parsed.normalisedNo}`;
}

export function parseSaleNotesMeta(rawNotes?: string | null, createdAt?: string) {
  const parts = String(rawNotes || '')
    .split(' • ')
    .map((s) => s.trim())
    .filter(Boolean);
  let memoNumber = '';
  const fallbackDay = createdAt && /^\d{4}-\d{2}-\d{2}/.test(createdAt)
    ? createdAt.slice(0, 10)
    : todayISODate();
  let billDate = fallbackDay;
  let hasBillDateMeta = false;
  const other: string[] = [];

  for (const p of parts) {
    if (p.startsWith('Memo / Bill No:')) {
      memoNumber = p.slice('Memo / Bill No:'.length).trim();
    } else if (p.startsWith('Bill Date:')) {
      const d = p.slice('Bill Date:'.length).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        billDate = d;
        hasBillDateMeta = true;
      }
    } else {
      other.push(p);
    }
  }

  return {
    memoNumber,
    billDate,
    hasBillDateMeta,
    notes: other.join(' • '),
  };
}

export function replaceMemoInNotes(rawNotes: string | undefined, newMemoNo: string): string | undefined {
  const cleanNew = newMemoNo.trim();
  const parts = String(rawNotes || '')
    .split(' • ')
    .map((s) => s.trim())
    .filter(Boolean);

  let replaced = false;
  const nextParts: string[] = [];
  for (const p of parts) {
    if (p.startsWith('Memo / Bill No:')) {
      if (cleanNew) {
        nextParts.push(`Memo / Bill No: ${cleanNew}`);
      }
      replaced = true;
    } else {
      nextParts.push(p);
    }
  }

  if (!replaced && cleanNew) {
    nextParts.unshift(`Memo / Bill No: ${cleanNew}`);
  }

  const joined = nextParts.join(' • ').trim();
  return joined || undefined;
}

export function formatBillDateForError(billDate?: string): string {
  const s = String(billDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const [y, m, d] = s.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[(m || 1) - 1] || ''} ${y}`;
}
