import { Sale } from '../types/inventory';
import { parseSaleNotesMeta } from './billSeries';

export interface SavedVehicle {
  id: string;
  name: string;
  number: string;
  numberKey: string;
  createdBy: string;
  createdAt: string;
}

export interface UsedVehicle {
  number: string;
  numberKey: string;
  billDate: string;
  billDateLabel: string;
}

export function normalizeVehicleNumber(raw?: string | null): string {
  return String(raw || '').trim().toUpperCase();
}

export function vehicleNumberKey(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatShortVehicleDate(isoDay: string): string {
  const s = String(isoDay || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const [, mStr, dStr] = s.split('-');
  const d = Number(dStr);
  const m = Number(mStr);
  if (!d || !m || m < 1 || m > 12) return '';
  return `${d} ${SHORT_MONTHS[m - 1]}`;
}

export function filterSavedVehicles(vehicles: SavedVehicle[], query: string): SavedVehicle[] {
  const qKey = vehicleNumberKey(query);
  if (!qKey) return vehicles;
  return vehicles.filter(
    (v) =>
      vehicleNumberKey(v.name).includes(qKey) ||
      vehicleNumberKey(v.number).includes(qKey)
  );
}

export function buildUsedBeforeVehicles(
  sales: Sale[],
  savedVehicles: SavedVehicle[],
  limit = 20
): UsedVehicle[] {
  const savedKeys = new Set(savedVehicles.map((v) => v.numberKey));

  const dated = sales
    .filter((s) => normalizeVehicleNumber(s.vehicleNumber).length > 0)
    .map((s) => {
      const meta = parseSaleNotesMeta(s.notes, s.createdAt);
      const number = normalizeVehicleNumber(s.vehicleNumber);
      const numberKey = vehicleNumberKey(number);
      return {
        number,
        numberKey,
        billDate: meta.billDate,
        createdAt: String(s.createdAt || ''),
      };
    })
    .filter((x) => x.numberKey && !savedKeys.has(x.numberKey));

  // Newest bill date first, tie-breaking by createdAt descending
  dated.sort(
    (a, b) =>
      b.billDate.localeCompare(a.billDate) ||
      b.createdAt.localeCompare(a.createdAt)
  );

  const seen = new Set<string>();
  const result: UsedVehicle[] = [];
  for (const item of dated) {
    if (seen.has(item.numberKey)) continue;
    seen.add(item.numberKey);
    result.push({
      number: item.number,
      numberKey: item.numberKey,
      billDate: item.billDate,
      billDateLabel: formatShortVehicleDate(item.billDate),
    });
    if (result.length >= limit) break;
  }
  return result;
}

export function filterUsedVehicles(used: UsedVehicle[], query: string): UsedVehicle[] {
  const qKey = vehicleNumberKey(query);
  if (!qKey) return used;
  return used.filter((u) => vehicleNumberKey(u.number).includes(qKey));
}

export function matchSavedVehicleByName(
  typed: string,
  savedVehicles: SavedVehicle[]
): SavedVehicle | null {
  const clean = String(typed || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!clean) return null;
  return (
    savedVehicles.find(
      (v) => v.name.trim().replace(/\s+/g, ' ').toLowerCase() === clean
    ) || null
  );
}
