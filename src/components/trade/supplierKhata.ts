import { Purchase } from '../../types/inventory';
import { moneyPosition, round2 } from '../../utils/tradeMath';
import { customerNameKey } from './customerKhata';

export interface SavedSupplierSummaryInput {
  id: string;
  name: string;
  nameKey: string;
  phone?: string;
  address?: string;
  gstin?: string;
  openingDue?: number;
}

export interface SupplierSummary {
  key: string;
  purchaseIds: string[];
  name: string;
  phone: string;
  poCount: number;
  totalBought: number;
  balanceToPay: number;
  billsToPay: number;
  openingDue: number; // + supplier owes you (Db), − you owe the supplier (Cr)
  savedId?: string;
  address: string;
  gstin: string;
}

const normPhoneDigits = (phone?: string): string => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
};

export function buildSupplierSummaries(
  purchases: Purchase[],
  savedSuppliers: SavedSupplierSummaryInput[] = []
): SupplierSummary[] {
  const map = new Map<string, SupplierSummary>();
  const nameToKey = new Map<string, string>();

  // First pass for purchases with phone so name-only matches can link when clean
  for (const p of purchases) {
    if (p.status === 'cancelled') continue;
    const phoneDigits = normPhoneDigits(p.supplier.phone);
    const normName = p.supplier.name.trim().toLowerCase();
    if (phoneDigits && normName && !nameToKey.has(normName)) {
      nameToKey.set(normName, `phone:${phoneDigits}`);
    }
  }

  for (const p of purchases) {
    if (p.status === 'cancelled') continue;
    const phoneDigits = normPhoneDigits(p.supplier.phone);
    const normName = p.supplier.name.trim().toLowerCase();
    const key = phoneDigits
      ? `phone:${phoneDigits}`
      : nameToKey.get(normName) || `name:${normName || 'unknown'}`;

    const pos = moneyPosition(p);
    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        name: p.supplier.name.trim() || 'Supplier',
        phone: p.supplier.phone?.trim() || '',
        purchaseIds: [],
        poCount: 0,
        totalBought: 0,
        balanceToPay: 0,
        billsToPay: 0,
        openingDue: 0,
        address: '',
        gstin: '',
      };
      map.set(key, entry);
    } else if (!entry.phone && p.supplier.phone?.trim()) {
      entry.phone = p.supplier.phone.trim();
    }
    entry.poCount += 1;
    entry.purchaseIds.push(p.id);
    entry.totalBought = round2(entry.totalBought + (p.grandTotal || 0));
    entry.billsToPay = round2(entry.billsToPay + Math.max(0, pos.balance));
  }

  // Saved suppliers: details and opening balance (also suppliers with no bill yet)
  const used = new Set<string>();
  for (const e of map.values()) {
    const ek = customerNameKey(e.name);
    const sv = savedSuppliers.find((x) => x.nameKey === ek);
    if (sv) {
      used.add(sv.id);
      e.savedId = sv.id;
      e.openingDue = sv.openingDue || 0;
      e.address = sv.address || '';
      e.gstin = sv.gstin || '';
      if (sv.phone) e.phone = sv.phone;
    }
  }
  for (const sv of savedSuppliers) {
    if (used.has(sv.id)) continue;
    map.set(`saved:${sv.id}`, {
      key: `saved:${sv.id}`,
      purchaseIds: [],
      name: sv.name,
      phone: sv.phone || '',
      poCount: 0,
      totalBought: 0,
      balanceToPay: 0,
      billsToPay: 0,
      openingDue: sv.openingDue || 0,
      savedId: sv.id,
      address: sv.address || '',
      gstin: sv.gstin || '',
    });
  }
  for (const e of map.values()) e.balanceToPay = round2(e.billsToPay - e.openingDue);

  return Array.from(map.values()).sort(
    (a, b) =>
      b.balanceToPay - a.balanceToPay ||
      b.totalBought - a.totalBought ||
      a.name.localeCompare(b.name)
  );
}
