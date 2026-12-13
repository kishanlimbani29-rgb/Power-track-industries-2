import { DriverPayment, Purchase, PurchaseReturn, Ride } from '../../types/inventory';
import type { StaffEntry } from '../StaffView';
import {
  combinedStatementPdf,
  StatementDateRange,
  StatementSourceRow,
  SupplierStatementRow,
} from '../../utils/tradeDocuments';
import {
  isRoleAmountVisible,
  UnifiedParty,
  UnifiedPartyVisibility,
} from './partyDirectory';
import { buildSupplierStatementRows } from './supplierKhata';

export interface CombinedStatementRawData {
  purchases: Purchase[];
  purchaseReturns: PurchaseReturn[];
  rides: Ride[];
  driverPayments: DriverPayment[];
  staffEntries: StaffEntry[];
}

export interface PreparedCombinedStatement {
  customerRows: StatementSourceRow[];
  supplierRows: SupplierStatementRow[];
  driverRides: Ride[];
  driverPayments: DriverPayment[];
  staffEntries: StaffEntry[];
  entryDates: string[];
}

/**
 * Collects all role-permitted statement inputs for a UnifiedParty so any account page
 * (Customer, Supplier, Driver, Staff) can build the exact same combined PDF and "All" date range.
 */
export function prepareCombinedStatementData(
  party: UnifiedParty | null,
  visibility: UnifiedPartyVisibility,
  raw: CombinedStatementRawData
): PreparedCombinedStatement {
  if (!party) {
    return {
      customerRows: [],
      supplierRows: [],
      driverRides: [],
      driverPayments: [],
      staffEntries: [],
      entryDates: [],
    };
  }

  const customerRows: StatementSourceRow[] =
    party.customerAccount && isRoleAmountVisible('customer', visibility)
      ? party.customerAccount.khataRows
      : [];

  const supplierRows: SupplierStatementRow[] =
    party.supplierSummary && isRoleAmountVisible('supplier', visibility)
      ? buildSupplierStatementRows(
          party.supplierSummary,
          raw.purchases,
          raw.purchaseReturns
        )
      : [];

  const driverUidSet = new Set(party.driverItems.map((d) => d.uid));
  const driverRides: Ride[] =
    driverUidSet.size > 0 && isRoleAmountVisible('driver', visibility)
      ? raw.rides.filter((r) => driverUidSet.has(r.driverUid) && r.status === 'approved')
      : [];
  const driverPayments: DriverPayment[] =
    driverUidSet.size > 0 && isRoleAmountVisible('driver', visibility)
      ? raw.driverPayments.filter((p) => driverUidSet.has(p.driverUid))
      : [];

  const staffIdSet = new Set(party.staffItems.map((s) => s.id));
  const staffEntries: StaffEntry[] =
    staffIdSet.size > 0 && isRoleAmountVisible('staff', visibility)
      ? raw.staffEntries.filter((e) => staffIdSet.has(e.staffId))
      : [];

  const entryDates: string[] = [];
  for (const r of customerRows) if (r.date) entryDates.push(r.date);
  for (const r of supplierRows) if (r.date) entryDates.push(r.date);
  for (const r of driverRides) if (r.rideDate) entryDates.push(r.rideDate);
  for (const p of driverPayments) if (p.date) entryDates.push(p.date);
  for (const e of staffEntries) if (e.date) entryDates.push(e.date);

  return {
    customerRows,
    supplierRows,
    driverRides,
    driverPayments,
    staffEntries,
    entryDates,
  };
}

export function generateCombinedStatementPdf(
  partyName: string,
  prepared: PreparedCombinedStatement,
  dateRange?: StatementDateRange
): Blob {
  return combinedStatementPdf({
    partyName,
    customerRows: prepared.customerRows,
    supplierRows: prepared.supplierRows,
    driverRides: prepared.driverRides,
    driverPayments: prepared.driverPayments,
    staffEntries: prepared.staffEntries,
    dateRange,
  });
}
