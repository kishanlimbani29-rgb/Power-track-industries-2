import { useCallback, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { useTrade } from '../context/TradeContext';
import { DriverPayment, Purchase, PurchaseReturn, Ride } from '../types/inventory';
import type { StaffEntry } from '../components/StaffView';
import { buildCustomerAccounts, CustomerAccount } from '../components/trade/customerKhata';
import { buildSupplierSummaries, SupplierSummary } from '../components/trade/supplierKhata';
import {
  buildDirectoryAccounts,
  buildUnifiedParties,
  computeLegacyMatchedLinks,
  DriverDirectoryInput,
  getDuplicateAccountKeys,
  PartyDirectoryAccount,
  PartyLink,
  PartyLinkMember,
  StaffDirectoryInput,
  UnifiedParty,
  UnifiedPartyVisibility,
} from '../components/trade/partyDirectory';
import { computeDriverDue } from '../utils/ridesUtils';
import { useOwnerRides } from './useRides';
import { computeStaffToPay, useStaffDirectory } from './useStaffData';
import {
  linkPartyAccounts,
  migrateLegacyPartyLinksIfNeeded,
  unlinkPartyGroup,
  usePartyLinks,
} from './usePartyLinks';

export interface UseUnifiedPartiesOptions {
  enabled?: boolean;
  customerAccounts?: CustomerAccount[];
  supplierList?: SupplierSummary[];
  /** Override supplier amount visibility (e.g. PurchaseView showPrices gate). */
  showSupplierAmounts?: boolean;
}

export interface UnifiedPartiesResult {
  parties: UnifiedParty[];
  allAccounts: PartyDirectoryAccount[];
  duplicateAccountKeys: Set<string>;
  links: PartyLink[];
  linksPermissionBlocked: boolean;
  customerAccounts: CustomerAccount[];
  supplierList: SupplierSummary[];
  loaded: boolean;
  visibility: UnifiedPartyVisibility;
  linkAccounts: (memberA: PartyLinkMember, memberB: PartyLinkMember) => Promise<string>;
  unlinkParty: (linkId: string) => Promise<void>;
  raw: {
    purchases: Purchase[];
    purchaseReturns: PurchaseReturn[];
    rides: Ride[];
    driverPayments: DriverPayment[];
    staffEntries: StaffEntry[];
  };
}

export function useUnifiedParties(options: UseUnifiedPartiesOptions = {}): UnifiedPartiesResult {
  const enabled = options.enabled !== false;
  const { role, permissions, teamMembers, realUserUid, realUserName } = useAuth();
  const trade = useTrade();

  useEffect(() => {
    if (!enabled) return;
    trade.loadAllTrade();
  }, [enabled, trade.loadAllTrade]);

  const canSeeCustomers = enabled && Boolean(permissions.canViewSalesOption);
  const canSeePurchases =
    enabled && Boolean(permissions.canViewPurchaseOption || permissions.canReceivePurchase);
  const canSeeDriverAmounts = enabled && Boolean(permissions.canManageRides);
  const canSeeStaff = enabled && Boolean(permissions.canViewStaffOption);
  const canSeeStaffAmounts = Boolean(canSeeStaff && permissions.canViewStaffSalary);

  const customerAccounts = useMemo(() => {
    if (!enabled) return [];
    if (options.customerAccounts) return options.customerAccounts;
    if (!canSeeCustomers) return [];
    return buildCustomerAccounts(
      trade.sales,
      trade.salesReturns,
      trade.customerAdvances,
      trade.savedCustomers
    );
  }, [
    enabled,
    options.customerAccounts,
    canSeeCustomers,
    trade.sales,
    trade.salesReturns,
    trade.customerAdvances,
    trade.savedCustomers,
  ]);

  const supplierList = useMemo(() => {
    if (!enabled) return [];
    if (options.supplierList) return options.supplierList;
    if (!canSeePurchases) return [];
    return buildSupplierSummaries(trade.purchases, trade.savedSuppliers || []);
  }, [enabled, options.supplierList, canSeePurchases, trade.purchases, trade.savedSuppliers]);

  const {
    rides,
    payments: driverPayments,
    loaded: ridesLoaded,
  } = useOwnerRides(canSeeDriverAmounts);
  const {
    staff: staffMembers,
    entries: staffEntries,
    staffLoaded,
    entriesLoaded,
  } = useStaffDirectory(canSeeStaff, canSeeStaffAmounts);

  const {
    links: storedLinks,
    loaded: linksLoaded,
    migrationDone,
    permissionBlocked: linksPermissionBlocked,
  } = usePartyLinks(enabled);

  const drivers = useMemo<DriverDirectoryInput[]>(() => {
    if (!enabled) return [];
    const map = new Map<string, { uid: string; name: string }>();

    for (const m of teamMembers) {
      if (m.role === 'driver' && m.status === 'active') {
        map.set(m.uid, { uid: m.uid, name: m.displayName || m.email || 'Driver' });
      }
    }
    if (canSeeDriverAmounts) {
      for (const r of rides) {
        if (r.driverUid && !map.has(r.driverUid)) {
          map.set(r.driverUid, { uid: r.driverUid, name: r.driverName || 'Driver' });
        }
      }
      for (const p of driverPayments) {
        if (p.driverUid && !map.has(p.driverUid)) {
          map.set(p.driverUid, { uid: p.driverUid, name: p.driverName || 'Driver' });
        }
      }
    }

    const list: DriverDirectoryInput[] = [];
    map.forEach(({ uid, name }) => {
      const due = canSeeDriverAmounts
        ? computeDriverDue(
            rides.filter((r) => r.driverUid === uid),
            driverPayments.filter((p) => p.driverUid === uid)
          )
        : 0;
      list.push({ uid, name, due });
    });
    return list;
  }, [enabled, teamMembers, canSeeDriverAmounts, rides, driverPayments]);

  const staff = useMemo<StaffDirectoryInput[]>(() => {
    if (!canSeeStaff) return [];
    const byStaffId = new Map<string, typeof staffEntries>();
    if (canSeeStaffAmounts) {
      for (const e of staffEntries) {
        const arr = byStaffId.get(e.staffId);
        if (arr) arr.push(e);
        else byStaffId.set(e.staffId, [e]);
      }
    }
    return staffMembers.map((m) => ({
      id: m.id,
      name: m.name,
      phone: m.phone,
      work: m.work,
      toPay: canSeeStaffAmounts ? computeStaffToPay(byStaffId.get(m.id) || []) : 0,
    }));
  }, [canSeeStaff, canSeeStaffAmounts, staffMembers, staffEntries]);

  const canSeeSupplierAmounts =
    options.showSupplierAmounts !== undefined
      ? enabled && options.showSupplierAmounts
      : Boolean(enabled && permissions.canViewCostPerUnit && canSeePurchases);

  const visibility = useMemo<UnifiedPartyVisibility>(
    () => ({
      canSeeCustomerAmounts: canSeeCustomers,
      canSeeSupplierAmounts,
      canSeeDriverAmounts,
      canSeeStaffAmounts,
    }),
    [canSeeCustomers, canSeeSupplierAmounts, canSeeDriverAmounts, canSeeStaffAmounts]
  );

  const dataLoaded =
    !enabled ||
    ((!canSeeCustomers || trade.tradeFullyLoaded) &&
      (!canSeePurchases || trade.purchasesFullyLoaded) &&
      (!canSeeDriverAmounts || ridesLoaded) &&
      (!canSeeStaff || staffLoaded) &&
      (!canSeeStaffAmounts || entriesLoaded));

  const legacyLinks = useMemo(
    () =>
      enabled && (linksPermissionBlocked || !migrationDone)
        ? computeLegacyMatchedLinks({
            customers: customerAccounts,
            suppliers: supplierList,
            drivers,
            staff,
          })
        : [],
    [enabled, linksPermissionBlocked, migrationDone, customerAccounts, supplierList, drivers, staff]
  );

  // One-time migration on first load: store previously matched groups in `party_links`
  // Only the Owner (who has access to all 4 lists) runs the one-time migration so no partial list overwrites it.
  useEffect(() => {
    if (!enabled || !dataLoaded || !linksLoaded) return;
    if (linksPermissionBlocked || migrationDone) return;
    if (role !== 'admin') return;
    void migrateLegacyPartyLinksIfNeeded(legacyLinks, {
      uid: realUserUid,
      name: realUserName,
    });
  }, [
    enabled,
    dataLoaded,
    linksLoaded,
    linksPermissionBlocked,
    migrationDone,
    role,
    legacyLinks,
    realUserUid,
    realUserName,
  ]);

  // Use stored `party_links`; while rules aren't deployed yet or before initial migration finishes,
  // keep previously matched groups linked in memory so currently merged accounts don't break.
  const effectiveLinks = useMemo<PartyLink[]>(() => {
    if (!enabled) return [];
    if (linksPermissionBlocked) return legacyLinks;
    if (!migrationDone && storedLinks.length === 0) return legacyLinks;
    return storedLinks;
  }, [enabled, linksPermissionBlocked, migrationDone, storedLinks, legacyLinks]);

  const parties = useMemo(
    () =>
      enabled
        ? buildUnifiedParties({
            customers: customerAccounts,
            suppliers: supplierList,
            drivers,
            staff,
            links: effectiveLinks,
            visibility,
          })
        : [],
    [enabled, customerAccounts, supplierList, drivers, staff, effectiveLinks, visibility]
  );

  const allAccounts = useMemo(
    () =>
      enabled
        ? buildDirectoryAccounts(
            {
              customers: customerAccounts,
              suppliers: supplierList,
              drivers,
              staff,
            },
            effectiveLinks
          )
        : [],
    [enabled, customerAccounts, supplierList, drivers, staff, effectiveLinks]
  );

  const duplicateAccountKeys = useMemo(
    () => getDuplicateAccountKeys(allAccounts),
    [allAccounts]
  );

  const linkAccounts = useCallback(
    (memberA: PartyLinkMember, memberB: PartyLinkMember) =>
      linkPartyAccounts(effectiveLinks, memberA, memberB, {
        uid: realUserUid,
        name: realUserName,
      }),
    [effectiveLinks, realUserUid, realUserName]
  );

  const unlinkParty = useCallback((linkId: string) => unlinkPartyGroup(linkId), []);

  const loaded = dataLoaded && (!enabled || linksLoaded);

  return {
    parties,
    allAccounts,
    duplicateAccountKeys,
    links: effectiveLinks,
    linksPermissionBlocked,
    customerAccounts,
    supplierList,
    loaded,
    visibility,
    linkAccounts,
    unlinkParty,
    raw: {
      purchases: canSeePurchases ? trade.purchases : [],
      purchaseReturns: canSeePurchases ? trade.purchaseReturns : [],
      rides: canSeeDriverAmounts ? rides : [],
      driverPayments: canSeeDriverAmounts ? driverPayments : [],
      staffEntries: canSeeStaffAmounts ? staffEntries : [],
    },
  };
}
