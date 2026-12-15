import type { RolePermissions, UserRole } from '../../types/inventory';
import { round2 } from '../../utils/tradeMath';
import { CustomerAccount, customerNameKey, customerPhoneKey } from './customerKhata';
import { SupplierSummary } from './supplierKhata';

export type PartyRole = 'customer' | 'supplier' | 'driver' | 'staff';

export const PARTY_ROLE_LABELS: Record<PartyRole, string> = {
  customer: 'Customer',
  supplier: 'Supplier',
  driver: 'Driver',
  staff: 'Staff',
};

const CANONICAL_ROLES: PartyRole[] = ['customer', 'supplier', 'driver', 'staff'];

/** Exact normalized person name: ignore case, trim ends, collapse multiple spaces. */
export const personNameKey = (name?: string): string => customerNameKey(name);

/** Normalized phone key (last 10 digits if >= 6 digits; empty otherwise). */
export const personPhoneKey = (phone?: string): string => customerPhoneKey(phone);

export interface DriverDirectoryInput {
  uid: string;
  name: string;
  phone?: string;
  due: number; // + you owe driver (Cr), - driver owes you (Db)
}

export interface StaffDirectoryInput {
  id: string;
  name: string;
  phone?: string;
  work?: string;
  toPay: number; // + you owe staff (Cr), - staff owes you (Db)
}

export interface PartyLinkMember {
  role: PartyRole;
  /** Stable identifier: customer (savedCustomerId || key), supplier (savedId || key), driver (uid), staff (id) */
  accountId: string;
  /** Fallback key for customers/suppliers (e.g. phone:... or name:...) */
  altKey?: string;
  name: string;
}

export interface PartyLink {
  id: string;
  members: PartyLinkMember[];
  createdAt: string;
  createdBy?: string;
  createdByName?: string;
}

export interface PartyDirectoryAccount {
  role: PartyRole;
  accountId: string;
  altKey?: string;
  /** Key used to open this account in its role screen */
  navKey: string;
  name: string;
  nameKey: string;
  phone: string;
  linkId?: string;
}

export interface NameConflict {
  role: PartyRole;
  roleLabel: string;
  accountId: string;
  navKey: string;
  name: string;
  message: string;
}

export interface UnifiedPartyVisibility {
  canSeeCustomerAmounts?: boolean;
  canSeeSupplierAmounts?: boolean;
  canSeeDriverAmounts?: boolean;
  canSeeStaffAmounts?: boolean;
}

export interface UnifiedParty {
  id: string;
  /** Set when this party comes from an explicit `party_links` record */
  linkId?: string;
  name: string;
  nameKey: string;
  phone: string;
  phoneKey: string;
  address: string;
  city: string;
  gstin: string;
  work: string;
  roles: PartyRole[];
  hasCustomer: boolean;
  hasSupplier: boolean;
  hasDriver: boolean;
  hasStaff: boolean;
  customerAccount?: CustomerAccount;
  supplierSummary?: SupplierSummary;
  driverItems: DriverDirectoryInput[];
  staffItems: StaffDirectoryInput[];
  /** Signed customer balance: + they owe you (Db), - you owe them (Cr) */
  customerDb: number;
  /** Signed supplier balance: + you owe them (Cr), - they owe you (Db) */
  supplierCr: number;
  /** Signed driver balance: + you owe them (Cr), - they owe you (Db) */
  driverCr: number;
  /** Signed staff balance: + you owe them (Cr), - they owe you (Db) */
  staffCr: number;
  /** Net = customerDb - supplierCr - driverCr - staffCr (+ they owe you, - you pay them) */
  netBalance: number;
  /** False when any role on this person is hidden from the current user */
  canShowBalance: boolean;
}

interface RawRoleRecord {
  recordKey: string;
  role: PartyRole;
  accountId: string;
  altKey?: string;
  navKey: string;
  name: string;
  nameKey: string;
  phone: string;
  phoneKey: string;
  address: string;
  city: string;
  gstin: string;
  work: string;
  customerAccount?: CustomerAccount;
  supplierSummary?: SupplierSummary;
  driverItem?: DriverDirectoryInput;
  staffItem?: StaffDirectoryInput;
}

export function getCustomerAccountId(c: Pick<CustomerAccount, 'savedCustomerId' | 'key'>): string {
  return c.savedCustomerId || c.key;
}

export function getSupplierAccountId(s: Pick<SupplierSummary, 'savedId' | 'key'>): string {
  return s.savedId || s.key;
}

export function matchesLinkMember(
  member: Pick<PartyLinkMember, 'role' | 'accountId' | 'altKey'>,
  target: { role: PartyRole; accountId: string; altKey?: string }
): boolean {
  if (member.role !== target.role) return false;
  if (member.accountId === target.accountId) return true;
  if (target.altKey && (member.accountId === target.altKey || member.altKey === target.altKey)) {
    return true;
  }
  if (member.altKey && member.altKey === target.accountId) {
    return true;
  }
  return false;
}

export function toPartyLinkMember(
  acc: Pick<PartyDirectoryAccount, 'role' | 'accountId' | 'altKey' | 'name'>
): PartyLinkMember {
  return acc.altKey
    ? { role: acc.role, accountId: acc.accountId, altKey: acc.altKey, name: acc.name }
    : { role: acc.role, accountId: acc.accountId, name: acc.name };
}

function collectRawRecords(input: {
  customers: CustomerAccount[];
  suppliers: SupplierSummary[];
  drivers: DriverDirectoryInput[];
  staff: StaffDirectoryInput[];
}): RawRoleRecord[] {
  const records: RawRoleRecord[] = [];

  for (const c of input.customers) {
    const cleanName = (c.name || '').trim().replace(/\s+/g, ' ');
    const nk = personNameKey(cleanName);
    if (!nk) continue;
    const phone = (c.phone || '').trim();
    const accountId = getCustomerAccountId(c);
    records.push({
      recordKey: `customer:${c.key}`,
      role: 'customer',
      accountId,
      altKey: c.key,
      navKey: c.key,
      name: cleanName,
      nameKey: nk,
      phone,
      phoneKey: personPhoneKey(phone),
      address: (c.address || '').trim(),
      city: (c.city || '').trim(),
      gstin: (c.gstin || '').trim(),
      work: '',
      customerAccount: c,
    });
  }

  for (const s of input.suppliers) {
    const cleanName = (s.name || '').trim().replace(/\s+/g, ' ');
    const nk = personNameKey(cleanName);
    if (!nk) continue;
    const phone = (s.phone || '').trim();
    const accountId = getSupplierAccountId(s);
    records.push({
      recordKey: `supplier:${s.key}`,
      role: 'supplier',
      accountId,
      altKey: s.key,
      navKey: s.key,
      name: cleanName,
      nameKey: nk,
      phone,
      phoneKey: personPhoneKey(phone),
      address: (s.address || '').trim(),
      city: '',
      gstin: (s.gstin || '').trim(),
      work: '',
      supplierSummary: s,
    });
  }

  for (const d of input.drivers) {
    const cleanName = (d.name || '').trim().replace(/\s+/g, ' ');
    const nk = personNameKey(cleanName);
    if (!nk) continue;
    const phone = (d.phone || '').trim();
    records.push({
      recordKey: `driver:${d.uid}`,
      role: 'driver',
      accountId: d.uid,
      navKey: d.uid,
      name: cleanName,
      nameKey: nk,
      phone,
      phoneKey: personPhoneKey(phone),
      address: '',
      city: '',
      gstin: '',
      work: '',
      driverItem: d,
    });
  }

  for (const st of input.staff) {
    const cleanName = (st.name || '').trim().replace(/\s+/g, ' ');
    const nk = personNameKey(cleanName);
    if (!nk) continue;
    const phone = (st.phone || '').trim();
    records.push({
      recordKey: `staff:${st.id}`,
      role: 'staff',
      accountId: st.id,
      navKey: st.id,
      name: cleanName,
      nameKey: nk,
      phone,
      phoneKey: personPhoneKey(phone),
      address: '',
      city: '',
      gstin: '',
      work: (st.work || '').trim(),
      staffItem: st,
    });
  }

  return records;
}

function stableLegacyLinkId(members: PartyLinkMember[]): string {
  const sig = [...members]
    .sort((a, b) => CANONICAL_ROLES.indexOf(a.role) - CANONICAL_ROLES.indexOf(b.role) || a.accountId.localeCompare(b.accountId))
    .map((m) => `${m.role}:${m.accountId}`)
    .join('|');
  // FNV-1a 32-bit hash for a clean, deterministic Firestore document ID
  let h = 0x811c9dc5;
  for (let i = 0; i < sig.length; i++) {
    h ^= sig.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `legacy_${(h >>> 0).toString(36)}`;
}

/**
 * Computes initial link groups matching the previous exact-name + phone-guard rule.
 * Used ONLY for one-time migration on first load so currently merged accounts stay merged.
 */
export function computeLegacyMatchedLinks(input: {
  customers: CustomerAccount[];
  suppliers: SupplierSummary[];
  drivers: DriverDirectoryInput[];
  staff: StaffDirectoryInput[];
}): PartyLink[] {
  const records = collectRawRecords(input);
  const byName = new Map<string, RawRoleRecord[]>();
  for (const rec of records) {
    const arr = byName.get(rec.nameKey);
    if (arr) arr.push(rec);
    else byName.set(rec.nameKey, [rec]);
  }

  const out: PartyLink[] = [];
  const emitGroup = (group: RawRoleRecord[]) => {
    const distinctRoles = new Set(group.map((r) => r.role));
    if (distinctRoles.size < 2) return;
    // Keep at most one record per role (first in canonical order)
    const chosen: PartyLinkMember[] = [];
    for (const role of CANONICAL_ROLES) {
      const rec = group.find((r) => r.role === role);
      if (rec) {
        chosen.push(
          rec.altKey
            ? { role: rec.role, accountId: rec.accountId, altKey: rec.altKey, name: rec.name }
            : { role: rec.role, accountId: rec.accountId, name: rec.name }
        );
      }
    }
    if (chosen.length >= 2) {
      out.push({
        id: stableLegacyLinkId(chosen),
        members: chosen,
        createdAt: '',
      });
    }
  };

  for (const recs of byName.values()) {
    const phoneGroups = new Map<string, RawRoleRecord[]>();
    const noPhone: RawRoleRecord[] = [];
    for (const r of recs) {
      if (r.phoneKey) {
        const list = phoneGroups.get(r.phoneKey);
        if (list) list.push(r);
        else phoneGroups.set(r.phoneKey, [r]);
      } else {
        noPhone.push(r);
      }
    }

    if (phoneGroups.size === 0) {
      emitGroup(noPhone);
    } else if (phoneGroups.size === 1) {
      const [[, list]] = Array.from(phoneGroups.entries());
      emitGroup([...list, ...noPhone]);
    } else {
      for (const list of phoneGroups.values()) {
        emitGroup(list);
      }
      if (noPhone.length > 0) {
        emitGroup(noPhone);
      }
    }
  }

  return out;
}

function buildCluster(
  id: string,
  records: RawRoleRecord[],
  visibility: UnifiedPartyVisibility,
  linkId?: string
): UnifiedParty {
  const byRolePriority = [...records].sort(
    (a, b) => CANONICAL_ROLES.indexOf(a.role) - CANONICAL_ROLES.indexOf(b.role)
  );
  const primary = byRolePriority[0];
  const name = byRolePriority.find((r) => r.name.trim())?.name.trim() || 'Party';
  const nameKey = personNameKey(name);
  const phone = byRolePriority.find((r) => r.phone.trim())?.phone.trim() || '';
  const phoneKey = personPhoneKey(phone);
  const address = byRolePriority.find((r) => r.address.trim())?.address.trim() || '';
  const city = byRolePriority.find((r) => r.city.trim())?.city.trim() || '';
  const gstin = byRolePriority.find((r) => r.gstin.trim())?.gstin.trim() || '';
  const work = byRolePriority.find((r) => r.work.trim())?.work.trim() || '';

  const roleSet = new Set<PartyRole>();
  let customerAccount: CustomerAccount | undefined;
  let supplierSummary: SupplierSummary | undefined;
  const driverItems: DriverDirectoryInput[] = [];
  const staffItems: StaffDirectoryInput[] = [];
  let customerDb = 0;
  let supplierCr = 0;
  let driverCr = 0;
  let staffCr = 0;

  for (const r of byRolePriority) {
    roleSet.add(r.role);
    if (r.role === 'customer' && r.customerAccount) {
      if (!customerAccount) customerAccount = r.customerAccount;
      customerDb = round2(customerDb + (r.customerAccount.balanceDue || 0));
    } else if (r.role === 'supplier' && r.supplierSummary) {
      if (!supplierSummary) supplierSummary = r.supplierSummary;
      const signed =
        typeof r.supplierSummary.signedBalance === 'number'
          ? r.supplierSummary.signedBalance
          : r.supplierSummary.balanceToPay || 0;
      supplierCr = round2(supplierCr + signed);
    } else if (r.role === 'driver' && r.driverItem) {
      driverItems.push(r.driverItem);
      driverCr = round2(driverCr + (r.driverItem.due || 0));
    } else if (r.role === 'staff' && r.staffItem) {
      staffItems.push(r.staffItem);
      staffCr = round2(staffCr + (r.staffItem.toPay || 0));
    }
  }

  const roles = CANONICAL_ROLES.filter((role) => roleSet.has(role));
  const hasCustomer = roleSet.has('customer');
  const hasSupplier = roleSet.has('supplier');
  const hasDriver = roleSet.has('driver');
  const hasStaff = roleSet.has('staff');

  const canSeeCustomer = visibility.canSeeCustomerAmounts ?? true;
  const canSeeSupplier = visibility.canSeeSupplierAmounts ?? true;
  const canSeeDriver = visibility.canSeeDriverAmounts ?? false;
  const canSeeStaff = visibility.canSeeStaffAmounts ?? false;

  const canShowBalance =
    (!hasCustomer || canSeeCustomer) &&
    (!hasSupplier || canSeeSupplier) &&
    (!hasDriver || canSeeDriver) &&
    (!hasStaff || canSeeStaff);

  const netBalance = round2(customerDb - supplierCr - driverCr - staffCr);

  return {
    id: id || `role:${primary.role}:${primary.accountId}`,
    ...(linkId ? { linkId } : {}),
    name,
    nameKey,
    phone,
    phoneKey,
    address,
    city,
    gstin,
    work,
    roles,
    hasCustomer,
    hasSupplier,
    hasDriver,
    hasStaff,
    customerAccount,
    supplierSummary,
    driverItems,
    staffItems,
    customerDb,
    supplierCr,
    driverCr,
    staffCr,
    netBalance,
    canShowBalance,
  };
}

/**
 * Builds the directory of Customer, Supplier, Driver and Staff accounts.
 * Merging happens ONLY for accounts explicitly connected in `links` (`party_links`).
 * Unlinked accounts remain separate even if they share a name.
 */
export function buildUnifiedParties(input: {
  customers: CustomerAccount[];
  suppliers: SupplierSummary[];
  drivers: DriverDirectoryInput[];
  staff: StaffDirectoryInput[];
  links?: PartyLink[];
  visibility?: UnifiedPartyVisibility;
}): UnifiedParty[] {
  const visibility = input.visibility || {};
  const links = input.links || [];
  const records = collectRawRecords(input);
  const claimed = new Set<string>();
  const out: UnifiedParty[] = [];

  for (const link of links) {
    if (!link.members || link.members.length < 2) continue;
    const matched: RawRoleRecord[] = [];
    for (const member of link.members) {
      const rec = records.find(
        (r) => !claimed.has(r.recordKey) && matchesLinkMember(member, r)
      );
      if (rec) {
        matched.push(rec);
      }
    }
    const distinctRoles = new Set(matched.map((r) => r.role));
    if (distinctRoles.size >= 2) {
      for (const rec of matched) claimed.add(rec.recordKey);
      out.push(buildCluster(`link:${link.id}`, matched, visibility, link.id));
    }
  }

  for (const rec of records) {
    if (claimed.has(rec.recordKey)) continue;
    out.push(buildCluster(`role:${rec.role}:${rec.accountId}`, [rec], visibility));
  }

  return out;
}

/** Flat canonical directory of every account across all 4 roles (for uniqueness checks, linking & warning dots). */
export function buildDirectoryAccounts(
  input: {
    customers: CustomerAccount[];
    suppliers: SupplierSummary[];
    drivers: DriverDirectoryInput[];
    staff: StaffDirectoryInput[];
  },
  links: PartyLink[] = []
): PartyDirectoryAccount[] {
  const records = collectRawRecords(input);
  return records.map((rec) => {
    const link = links.find((l) => l.members.some((m) => matchesLinkMember(m, rec)));
    return {
      role: rec.role,
      accountId: rec.accountId,
      altKey: rec.altKey,
      navKey: rec.navKey,
      name: rec.name,
      nameKey: rec.nameKey,
      phone: rec.phone,
      ...(link ? { linkId: link.id } : {}),
    };
  });
}

export type PartyLinkPlan =
  | { kind: 'noop'; linkId: string }
  | { kind: 'error'; message: string }
  | { kind: 'create'; members: PartyLinkMember[] }
  | { kind: 'update'; targetLinkId: string; members: PartyLinkMember[]; deleteLinkIds: string[] };

/**
 * Pure planner for linking two accounts into `party_links`.
 * Supports creating a new link or merging into an existing link group (e.g. adding Staff/Driver to Customer+Supplier).
 */
export function planPartyLinkMutation(
  existingLinks: PartyLink[],
  memberA: PartyLinkMember,
  memberB: PartyLinkMember
): PartyLinkPlan {
  if (memberA.role === memberB.role && matchesLinkMember(memberA, memberB)) {
    return { kind: 'error', message: 'Cannot link an account to itself.' };
  }
  if (memberA.role === memberB.role) {
    return { kind: 'error', message: `Cannot link two ${PARTY_ROLE_LABELS[memberA.role].toLowerCase()} accounts.` };
  }

  const linkA = existingLinks.find((l) => l.members.some((m) => matchesLinkMember(m, memberA)));
  const linkB = existingLinks.find((l) => l.members.some((m) => matchesLinkMember(m, memberB)));

  if (linkA && linkB && linkA.id === linkB.id) {
    return { kind: 'noop', linkId: linkA.id };
  }

  const combined: PartyLinkMember[] = [];
  const addUnique = (m: PartyLinkMember) => {
    if (combined.some((x) => matchesLinkMember(x, m))) return;
    combined.push(m);
  };

  if (linkA) linkA.members.forEach(addUnique);
  else addUnique(memberA);

  if (linkB) linkB.members.forEach(addUnique);
  else addUnique(memberB);

  // Ensure each role appears at most once in the combined link
  const seenRoles = new Set<PartyRole>();
  for (const m of combined) {
    if (seenRoles.has(m.role)) {
      return {
        kind: 'error',
        message: `Already linked to another ${PARTY_ROLE_LABELS[m.role].toLowerCase()}.`,
      };
    }
    seenRoles.add(m.role);
  }

  combined.sort((a, b) => CANONICAL_ROLES.indexOf(a.role) - CANONICAL_ROLES.indexOf(b.role));

  if (!linkA && !linkB) {
    return { kind: 'create', members: combined };
  }
  if (linkA && !linkB) {
    return { kind: 'update', targetLinkId: linkA.id, members: combined, deleteLinkIds: [] };
  }
  if (!linkA && linkB) {
    return { kind: 'update', targetLinkId: linkB.id, members: combined, deleteLinkIds: [] };
  }
  return {
    kind: 'update',
    targetLinkId: linkA!.id,
    members: combined,
    deleteLinkIds: [linkB!.id],
  };
}

/**
 * Checks if `rawName` collides with ANY account across Customers, Suppliers, Drivers, and Staff.
 * Exact normalized match (ignore case, trim ends, collapse multiple spaces).
 * Near names (e.g. "Om Plastic" vs "Om Plastics") return null.
 */
export function findCrossRoleNameConflict(
  rawName: string,
  allAccounts: PartyDirectoryAccount[],
  options?: {
    excludeRole?: PartyRole;
    excludeAccountId?: string;
    excludeAltKey?: string;
    excludeLinkId?: string;
  }
): NameConflict | null {
  const nk = personNameKey(rawName);
  if (!nk) return null;

  for (const acc of allAccounts) {
    if (acc.nameKey !== nk) continue;

    if (options?.excludeLinkId && acc.linkId && acc.linkId === options.excludeLinkId) {
      continue;
    }
    if (options?.excludeRole && acc.role === options.excludeRole) {
      if (
        (options.excludeAccountId && acc.accountId === options.excludeAccountId) ||
        (options.excludeAltKey && (acc.altKey === options.excludeAltKey || acc.navKey === options.excludeAltKey))
      ) {
        continue;
      }
    }

    const roleLabel = PARTY_ROLE_LABELS[acc.role];
    return {
      role: acc.role,
      roleLabel,
      accountId: acc.accountId,
      navKey: acc.navKey,
      name: acc.name,
      message: `This name is already used by ${roleLabel}. Use a different name.`,
    };
  }

  return null;
}

/**
 * Returns a Set of `${role}:${navKey}` and `${role}:${accountId}` keys for accounts that share
 * their normalized name with another unlinked account (for rendering the small warning dot).
 * Accounts linked together under the same `linkId` count as one person and are NOT flagged.
 */
export function getDuplicateAccountKeys(allAccounts: PartyDirectoryAccount[]): Set<string> {
  const byName = new Map<string, PartyDirectoryAccount[]>();
  for (const acc of allAccounts) {
    if (!acc.nameKey) continue;
    const list = byName.get(acc.nameKey);
    if (list) list.push(acc);
    else byName.set(acc.nameKey, [acc]);
  }

  const flagged = new Set<string>();
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    const distinctEntities = new Set<string>();
    for (const acc of list) {
      distinctEntities.add(acc.linkId ? `link:${acc.linkId}` : `acc:${acc.role}:${acc.accountId}`);
    }
    if (distinctEntities.size >= 2) {
      for (const acc of list) {
        flagged.add(`${acc.role}:${acc.navKey}`);
        flagged.add(`${acc.role}:${acc.accountId}`);
      }
    }
  }
  return flagged;
}

/** Role-specific permission check for linking accounts. */
export function hasRoleLinkPermission(
  role: PartyRole,
  userRole: UserRole | null | undefined,
  permissions: Partial<RolePermissions> | null | undefined
): boolean {
  if (userRole === 'admin') return true;
  if (!permissions) return false;
  if (role === 'customer') return Boolean(permissions.canEditSales || permissions.canCreateSales);
  if (role === 'supplier') return Boolean(permissions.canEditPurchase || permissions.canCreatePurchase);
  if (role === 'driver') return Boolean(permissions.canManageRides);
  return Boolean(permissions.canManageStaff);
}

/** Permission check for creating a new Customer or Supplier role on a person's page. */
export function canCreatePartyRole(
  targetRole: 'customer' | 'supplier',
  userRole: UserRole | null | undefined,
  permissions: Partial<RolePermissions> | null | undefined
): boolean {
  if (userRole === 'admin') return true;
  if (!permissions) return false;
  if (targetRole === 'customer') return Boolean(permissions.canCreateSales);
  return Boolean(permissions.canCreatePurchase || permissions.canEditPurchase);
}

/** Owner OR users with permission for BOTH roles can link those two roles. */
export function canLinkRolePair(
  roleA: PartyRole,
  roleB: PartyRole,
  userRole: UserRole | null | undefined,
  permissions: Partial<RolePermissions> | null | undefined
): boolean {
  if (roleA === roleB) return false;
  if (userRole === 'admin') return true;
  return (
    hasRoleLinkPermission(roleA, userRole, permissions) &&
    hasRoleLinkPermission(roleB, userRole, permissions)
  );
}

/** Returns target roles that can be linked from a given single-role page. */
export function getLinkableTargetRoles(
  sourceRole: PartyRole,
  userRole: UserRole | null | undefined,
  permissions: Partial<RolePermissions> | null | undefined
): PartyRole[] {
  if (sourceRole === 'customer') {
    return canLinkRolePair('customer', 'supplier', userRole, permissions) ? ['supplier'] : [];
  }
  if (sourceRole === 'supplier') {
    return canLinkRolePair('supplier', 'customer', userRole, permissions) ? ['customer'] : [];
  }
  return CANONICAL_ROLES.filter(
    (r) => r !== sourceRole && canLinkRolePair(sourceRole, r, userRole, permissions)
  );
}

/**
 * Strictly finds the UnifiedParty belonging to a specific account by role + key/id
 * (never merges or matches across unlinked accounts by name).
 */
export function findUnifiedPartyForAccount(
  parties: UnifiedParty[],
  target:
    | { role: 'customer'; key: string; savedId?: string }
    | { role: 'supplier'; key: string; savedId?: string }
    | { role: 'driver'; uid: string }
    | { role: 'staff'; id: string }
): UnifiedParty | null {
  if (target.role === 'customer') {
    return (
      parties.find(
        (p) =>
          p.customerAccount &&
          (p.customerAccount.key === target.key ||
            (target.savedId && p.customerAccount.savedCustomerId === target.savedId))
      ) || null
    );
  }
  if (target.role === 'supplier') {
    return (
      parties.find(
        (p) =>
          p.supplierSummary &&
          (p.supplierSummary.key === target.key ||
            (target.savedId && p.supplierSummary.savedId === target.savedId))
      ) || null
    );
  }
  if (target.role === 'driver') {
    return parties.find((p) => p.driverItems.some((d) => d.uid === target.uid)) || null;
  }
  return parties.find((p) => p.staffItems.some((s) => s.id === target.id)) || null;
}

const MODE_ORDER: Record<'sale' | 'purchase', PartyRole[]> = {
  sale: ['customer', 'supplier', 'driver', 'staff'],
  purchase: ['supplier', 'customer', 'driver', 'staff'],
};

function roleBucket(party: UnifiedParty, mode: 'sale' | 'purchase'): number {
  const order = MODE_ORDER[mode];
  for (let i = 0; i < order.length; i++) {
    if (party.roles.includes(order[i])) return i;
  }
  return order.length;
}

export function searchAndOrderUnifiedParties(
  parties: UnifiedParty[],
  query: string,
  mode: 'sale' | 'purchase',
  limit = 20
): UnifiedParty[] {
  const qNorm = personNameKey(query);
  const qLower = (query || '').trim().toLowerCase();
  const qDigits = (query || '').replace(/\D/g, '');

  const filtered = qLower
    ? parties.filter((p) => {
        if (p.nameKey.includes(qNorm)) return true;
        if (p.city && p.city.toLowerCase().includes(qLower)) return true;
        if (p.address && p.address.toLowerCase().includes(qLower)) return true;
        if (p.work && p.work.toLowerCase().includes(qLower)) return true;
        if (p.phone && p.phone.toLowerCase().includes(qLower)) return true;
        if (qDigits.length >= 3 && p.phone.replace(/\D/g, '').includes(qDigits)) return true;
        return false;
      })
    : parties;

  const sorted = [...filtered].sort((a, b) => {
    const ba = roleBucket(a, mode);
    const bb = roleBucket(b, mode);
    if (ba !== bb) return ba - bb;

    if (qNorm) {
      const aExact = a.nameKey === qNorm ? 0 : a.nameKey.startsWith(qNorm) ? 1 : 2;
      const bExact = b.nameKey === qNorm ? 0 : b.nameKey.startsWith(qNorm) ? 1 : 2;
      if (aExact !== bExact) return aExact - bExact;
    } else if (ba === 0 && mode === 'sale') {
      const diff = b.customerDb - a.customerDb;
      if (Math.abs(diff) > 0.009) return diff;
    }

    return a.name.localeCompare(b.name);
  });

  return limit > 0 ? sorted.slice(0, limit) : sorted;
}

export interface PartyBalanceBadge {
  text: string;
  tone: 'rose' | 'amber' | 'emerald';
}

export function formatUnifiedPartyBalance(
  party: UnifiedParty,
  fmt: (amount: number) => string
): PartyBalanceBadge | null {
  if (!party.canShowBalance) return null;

  if (party.roles.length === 1) {
    const onlyRole = party.roles[0];
    if (onlyRole === 'customer') {
      if (party.customerDb > 0.009) {
        return { text: `Due ${fmt(party.customerDb)}`, tone: 'rose' };
      }
      if (party.customerDb < -0.009) {
        return { text: `You owe ${fmt(-party.customerDb)}`, tone: 'amber' };
      }
      return { text: '₹0 due', tone: 'emerald' };
    }

    const cr =
      onlyRole === 'supplier'
        ? party.supplierCr
        : onlyRole === 'driver'
        ? party.driverCr
        : party.staffCr;

    if (cr > 0.009) {
      return { text: `To pay ${fmt(cr)}`, tone: 'amber' };
    }
    if (cr < -0.009) {
      return { text: `They owe ${fmt(-cr)}`, tone: 'rose' };
    }
    return { text: 'Settled', tone: 'emerald' };
  }

  // Multi-role (linked) person
  if (party.netBalance > 0.009) {
    return { text: `Net · they owe ${fmt(party.netBalance)}`, tone: 'rose' };
  }
  if (party.netBalance < -0.009) {
    return { text: `Net · you pay ${fmt(-party.netBalance)}`, tone: 'amber' };
  }
  return { text: 'Settled', tone: 'emerald' };
}

/** Match an entered name + optional phone against an existing party in the directory (safe disambiguation). */
export function findMatchingUnifiedParty(
  parties: UnifiedParty[],
  name: string,
  phone?: string,
  preferredRole?: PartyRole
): UnifiedParty | null {
  const nk = personNameKey(name);
  if (!nk) return null;
  const pk = personPhoneKey(phone);
  let candidates = parties.filter((p) => p.nameKey === nk);
  if (candidates.length === 0) return null;
  if (preferredRole) {
    const roleMatches = candidates.filter((p) => p.roles.includes(preferredRole));
    if (roleMatches.length > 0) candidates = roleMatches;
  }
  if (pk) {
    const exactPhone = candidates.find((p) => p.phoneKey === pk);
    if (exactPhone) return exactPhone;
    const noPhoneCandidate = candidates.find((p) => !p.phoneKey);
    if (noPhoneCandidate) return noPhoneCandidate;
    return null;
  }
  return candidates.length === 1 ? candidates[0] : candidates.find((p) => !p.phoneKey) || null;
}

export interface VisiblePartyRoleLine {
  role: PartyRole;
  label: string;
  /** Signed balance in role's native sign (customer: +Db, others: +Cr) */
  signedAmount: number;
  /** Contribution to net balance (+ they owe you, - you owe them) */
  netContribution: number;
  /** Signed human wording, e.g. "As supplier, you owe them ₹4,200" */
  text: string;
  tone: 'rose' | 'amber' | 'emerald';
}

export interface VisiblePartySummary {
  visibleRoles: PartyRole[];
  hasCombined: boolean;
  visibleNet: number;
  breakdown: VisiblePartyRoleLine[];
  netBadge: {
    text: string;
    shortText: string;
    tone: 'rose' | 'amber' | 'emerald';
  };
}

export function isRoleAmountVisible(
  role: PartyRole,
  visibility: UnifiedPartyVisibility
): boolean {
  if (role === 'customer') return visibility.canSeeCustomerAmounts ?? true;
  if (role === 'supplier') return visibility.canSeeSupplierAmounts ?? true;
  if (role === 'driver') return visibility.canSeeDriverAmounts ?? false;
  return visibility.canSeeStaffAmounts ?? false;
}

/**
 * Computes the privacy-safe combined summary for a person.
 * Roles whose amounts the current user cannot view are excluded completely from
 * both the breakdown and the net total so restricted balances never leak.
 */
export function getVisiblePartySummary(
  party: UnifiedParty,
  visibility: UnifiedPartyVisibility,
  fmt: (amount: number) => string
): VisiblePartySummary {
  const visibleRoles = party.roles.filter((r) => isRoleAmountVisible(r, visibility));
  const breakdown: VisiblePartyRoleLine[] = [];
  let visibleNet = 0;

  for (const role of visibleRoles) {
    if (role === 'customer') {
      const db = round2(party.customerDb);
      visibleNet = round2(visibleNet + db);
      if (db > 0.009) {
        breakdown.push({
          role,
          label: PARTY_ROLE_LABELS[role],
          signedAmount: db,
          netContribution: db,
          text: `As customer, they owe you ${fmt(db)}`,
          tone: 'rose',
        });
      } else if (db < -0.009) {
        breakdown.push({
          role,
          label: PARTY_ROLE_LABELS[role],
          signedAmount: db,
          netContribution: db,
          text: `As customer, you owe them ${fmt(-db)}`,
          tone: 'amber',
        });
      } else {
        breakdown.push({
          role,
          label: PARTY_ROLE_LABELS[role],
          signedAmount: 0,
          netContribution: 0,
          text: 'As customer, settled',
          tone: 'emerald',
        });
      }
      continue;
    }

    const cr = round2(
      role === 'supplier'
        ? party.supplierCr
        : role === 'driver'
        ? party.driverCr
        : party.staffCr
    );
    visibleNet = round2(visibleNet - cr);
    const roleWord = role; // 'supplier' | 'driver' | 'staff'
    if (cr > 0.009) {
      breakdown.push({
        role,
        label: PARTY_ROLE_LABELS[role],
        signedAmount: cr,
        netContribution: -cr,
        text: `As ${roleWord}, you owe them ${fmt(cr)}`,
        tone: 'amber',
      });
    } else if (cr < -0.009) {
      breakdown.push({
        role,
        label: PARTY_ROLE_LABELS[role],
        signedAmount: cr,
        netContribution: -cr,
        text: `As ${roleWord}, they owe you ${fmt(-cr)}`,
        tone: 'rose',
      });
    } else {
      breakdown.push({
        role,
        label: PARTY_ROLE_LABELS[role],
        signedAmount: 0,
        netContribution: 0,
        text: `As ${roleWord}, settled`,
        tone: 'emerald',
      });
    }
  }

  const netBadge: VisiblePartySummary['netBadge'] =
    visibleNet > 0.009
      ? {
          text: `Net · they owe you ${fmt(visibleNet)}`,
          shortText: `They owe you ${fmt(visibleNet)}`,
          tone: 'rose',
        }
      : visibleNet < -0.009
      ? {
          text: `Net · you owe them ${fmt(-visibleNet)}`,
          shortText: `You owe them ${fmt(-visibleNet)}`,
          tone: 'amber',
        }
      : {
          text: 'Net · settled',
          shortText: 'Settled',
          tone: 'emerald',
        };

  return {
    visibleRoles,
    hasCombined: visibleRoles.length >= 2,
    visibleNet,
    breakdown,
    netBadge,
  };
}
