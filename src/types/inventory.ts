// ---------------------------------------------------------------------------
// Cash & Bank
// ---------------------------------------------------------------------------
export type CashAccountType = 'cash' | 'bank' | 'od';

export interface CashAccount {
  id: string;
  name: string;
  type: CashAccountType;
  subtitle: string; // e.g. "Current · •• 4521"
  /** Balance before the first entry. For an OD account this is NEGATIVE (money used). */
  openingBalance: number;
  /** OD only */
  creditLimit?: number;
  interestRate?: number; // % per year
  interestDay?: number; // day of month the bank adds interest (1-28)
  createdByUid: string;
  createdByName: string;
  createdAt: any; // Firestore serverTimestamp
}

export type CashEntryKind = 'in' | 'out';
export type CashEntrySource = 'manual' | 'transfer' | 'interest' | 'payment';

export interface CashEntry {
  id: string;
  accountId: string;
  date: string; // YYYY-MM-DD (Asia/Kolkata)
  kind: CashEntryKind;
  amount: number;
  title: string; // who / what ("Mahadev Traders", "Tea & food", "HDFC Bank")
  note: string;
  source: CashEntrySource;
  /** Both sides of one transfer share this id */
  transferId?: string;
  /** source 'payment': the payment in another screen this entry mirrors (edit or delete it there) */
  linkType?: 'driver_payment' | 'customer_payment' | 'supplier_payment' | 'staff_payment';
  linkId?: string;
  /** Entries paid to / received from an expense type (rent, light bill ...): the expense type's id */
  expenseId?: string;
  /** Interest entries only: month the interest is for, "YYYY-MM" */
  interestMonth?: string;
  createdByUid: string;
  createdByName: string;
  createdAt: any; // Firestore serverTimestamp
}

/** A custom expense type added by the user (the built-in ones live in expenseUtils). */
export interface ExpenseCategory {
  id: string;
  name: string;
  /** hidden from Pay / Receive; old entries keep their name */
  removed?: boolean;
  createdByUid?: string;
  createdByName?: string;
  createdAt?: any;
}

export type ItemType = 'raw_material' | 'semi_finished' | 'finished_good' | 'both' | 'non_stock';

export type UserRole = 'admin' | 'manager' | 'staff' | 'viewer' | 'driver' | (string & {});

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  status?: 'active' | 'suspended' | 'pending';
  photoURL?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamInvite {
  id: string;
  email: string;
  role: UserRole;
  invitedBy: string;
  invitedByName?: string;
  createdAt: string;
}

export interface InventoryItem {
  id: string;
  name: string;
  sku: string;
  type: ItemType;
  category: string;
  unit: string;
  quantity: number;
  minStock: number;
  unitCost: number; // Cost to purchase or produce 1 unit
  sellingPrice: number; // Retail selling price (for finished goods)
  supplier?: string;
  location?: string;
  photoThumb?: string | null; // 160px JPEG thumbnail dataURL
  photoUpdatedAt?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  lastUpdatedBy?: string;
}

export interface ItemPhoto {
  id?: string; // itemId
  dataUrl: string; // Max 1000px high-res JPEG dataURL (< 300 KB)
  updatedAt: string;
  updatedBy: string;
}

export interface IngredientRequirement {
  rawItemId: string;
  rawItemName: string;
  quantity: number; // Amount needed per recipe batch
  unit: string;
}

export interface Recipe {
  id: string;
  name: string;
  finishedItemId: string;
  finishedItemName: string;
  yieldQuantity: number; // Output quantity produced per single batch (e.g., 10 loaves or 1 unit)
  laborCost: number; // Estimated labor / overhead cost per batch
  instructions?: string;
  ingredients: IngredientRequirement[];
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
}

export type StockMovementType =
  | 'in'
  | 'out'
  | 'production_consume'
  | 'production_yield'
  | 'adjustment'
  | 'waste';

export interface StockMovement {
  id: string;
  itemId: string;
  itemName: string;
  type: StockMovementType;
  quantity: number; // Positive number
  previousQuantity: number;
  newQuantity: number;
  reason?: string;
  referenceId?: string; // e.g. Batch ID
  performedBy?: string;
  performedByName?: string;
  timestamp: string;
  pending?: boolean; // In-memory UI flag only — never written to Firestore
}

export interface DeductedMaterial {
  rawItemId: string;
  rawItemName: string;
  quantity: number;
  unit: string;
  unitCost: number;
}

export interface ProductionBatch {
  id: string;
  recipeId: string;
  recipeName: string;
  finishedItemId: string;
  finishedItemName: string;
  batchMultiplier: number; // e.g., 2 batches
  quantityProduced: number; // Total units finished
  totalBatchCost: number;
  rawMaterialsDeducted: DeductedMaterial[];
  notes?: string;
  performedBy?: string;
  performedByName?: string;
  timestamp: string;
  // Void tracking for reversed production batches
  isVoid?: boolean;
  voidedAt?: string;
  voidedBy?: string;
  voidedByName?: string;
  voidReason?: string;
}

export type AuditRequestType = 'production' | 'dispatch' | 'raw_material_in'; // 'dispatch' kept for old requests; new sales go through the Sales page
export type AuditRequestStatus = 'pending' | 'approved' | 'rejected';

export interface AuditRequest {
  id: string;
  type: AuditRequestType;
  title: string;
  status: AuditRequestStatus;

  // Submitted by
  submittedBy: string;
  submittedByRole?: string;
  submittedAt: string;

  // For 'production':
  recipeId?: string;
  recipeName?: string;
  finishedItemId?: string;
  finishedItemName?: string;
  batchMultiplier?: number;
  expectedYield?: number;
  unit?: string;
  materialsNeeded?: Array<{
    rawItemId: string;
    rawItemName: string;
    quantity: number;
    unit: string;
  }>;

  // For 'dispatch':
  dispatchItemId?: string;
  dispatchItemName?: string;
  dispatchQuantity?: number;
  dispatchUnit?: string;
  customerOrDestination?: string;

  // For 'raw_material_in':
  rawItemId?: string;
  rawItemName?: string;
  rawQuantity?: number;
  rawUnit?: string;
  supplierName?: string;
  unitPurchaseCost?: number;
  batchNumber?: string;
  shelfLocation?: string;

  notes?: string;

  // Audit decision details
  auditedBy?: string;
  auditedAt?: string;
  auditNotes?: string;
  executionError?: string;
}

export type ChangeWindow = '15m' | '1h' | '2h' | 'eod' | '24h' | 'none';

export interface RolePermissions {
  canEditItems: boolean;
  canDeleteItems: boolean;
  canOpenProductDetail: boolean; // Tap on product card to open full product statement and ledger details
  canEditRecipes: boolean;
  canDeleteRecipes: boolean;
  canProduceBatch: boolean;
  canAdjustStock: boolean;
  canViewCostPerUnit: boolean; // View purchase cost per unit and raw ingredient unit costs
  canViewTotalAssetValue: boolean; // View total inventory asset valuation and line total values
  canViewFinances: boolean; // View margins and profit analytics
  canViewShelfOption: boolean; // View shelf & storage location analytics in Analytics & Reports
  canViewBatchProductionOption: boolean; // View Batch Production menu in shelf
  canViewAuditReports: boolean; // View Audit Reports menu in shelf
  canViewStockMovementsOption: boolean; // View Stock Movements menu in shelf
  canViewRolesAccessOption: boolean; // View Roles & Access Control menu in shelf
  canExportExcel: boolean; // Export inventory, movements, batches, and reports to Excel spreadsheets
  canSubmitAuditRequests: boolean; // Submit new production, dispatch, and raw material in requests
  canAuditRequests: boolean; // Review, audit, approve (take into account), and reject requests
  canManageUsers: boolean;
  // Sales & Purchase
  canViewSalesOption: boolean; // View Sales menu in shelf
  canCreateSales: boolean; // Create sales, cancel
  canEditSales: boolean; // Edit sale invoices (customer, items, quantities, rates, notes)
  canDeleteSales: boolean; // Delete sale invoices and return stock to inventory
  canRecordPayments: boolean; // Record customer payments & refunds
  canEditPayments: boolean; // Edit customer payment & advance entries
  canDeletePayments: boolean; // Remove customer payment & advance entries
  canCreateSalesReturn: boolean; // Record sales returns (credit notes)
  canEditSalesReturn: boolean; // Edit sales return details and quantities
  canDeleteSalesReturn: boolean; // Delete sales return (reverses stock restoration)
  canViewPurchaseOption: boolean; // View Purchase menu in shelf
  canCreatePurchase: boolean; // Create / cancel purchase orders
  canEditPurchase: boolean; // Edit purchase orders (supplier, items, quantities, rates, notes)
  canDeletePurchase: boolean; // Delete purchase orders and reverse received stock
  canReceivePurchase: boolean; // Receive goods into stock
  canRecordPurchasePayments: boolean; // Record supplier payments & refunds
  canCreatePurchaseReturn: boolean; // Return goods to supplier (debit notes)
  canEditPurchaseReturn: boolean; // Edit purchase return details and quantities
  canDeletePurchaseReturn: boolean; // Delete purchase return (reverses stock deduction)
  // Staff (attendance-free salary, advances & payments)
  canViewStaffOption: boolean; // See Staff menu and staff names
  canManageStaff: boolean; // Add / edit staff
  canViewStaffSalary: boolean; // See salaries, statements & balances
  canAddStaffSalary: boolean; // Add monthly salary (days + OT)
  canGiveStaffAdvance: boolean; // Give advance (upad)
  canPayStaffSalary: boolean; // Pay salary
  canEditStaffEntries: boolean; // Edit staff salary/advance/payment entries
  canDeleteStaffEntries: boolean; // Remove staff entries
  // Rides (auto rickshaw drivers & monthly settlement)
  canManageRides: boolean; // Approve/reject driver rides & record driver payments
  // Cash & Bank
  canManageCashBank: boolean; // See Cash & Bank, add accounts, record money in/out, transfers & OD interest
  // Time limit for changes
  changeWindow: ChangeWindow;
  canChangeOthersEntries: boolean;
}

export const TRADE_PERMISSION_KEYS = [
  'canViewSalesOption',
  'canCreateSales',
  'canEditSales',
  'canDeleteSales',
  'canRecordPayments',
  'canEditPayments',
  'canDeletePayments',
  'canCreateSalesReturn',
  'canEditSalesReturn',
  'canDeleteSalesReturn',
  'canViewPurchaseOption',
  'canCreatePurchase',
  'canEditPurchase',
  'canDeletePurchase',
  'canReceivePurchase',
  'canRecordPurchasePayments',
  'canCreatePurchaseReturn',
  'canEditPurchaseReturn',
  'canDeletePurchaseReturn',
] as const;

export type TradePermissionKey = (typeof TRADE_PERMISSION_KEYS)[number];

/** All Sales & Purchase switches set to one value (used by Grant All / Revoke All / blank roles). */
export const tradePermissions = (value: boolean): Pick<RolePermissions, TradePermissionKey> => ({
  canViewSalesOption: value,
  canCreateSales: value,
  canEditSales: value,
  canDeleteSales: value,
  canRecordPayments: value,
  canEditPayments: value,
  canDeletePayments: value,
  canCreateSalesReturn: value,
  canEditSalesReturn: value,
  canDeleteSalesReturn: value,
  canViewPurchaseOption: value,
  canCreatePurchase: value,
  canEditPurchase: value,
  canDeletePurchase: value,
  canReceivePurchase: value,
  canRecordPurchasePayments: value,
  canCreatePurchaseReturn: value,
  canEditPurchaseReturn: value,
  canDeletePurchaseReturn: value,
});

/** All Staff switches set to one value (Owner gets all; other roles start with none). */
export const staffPermissions = (value: boolean) => ({
  canViewStaffOption: value,
  canManageStaff: value,
  canViewStaffSalary: value,
  canAddStaffSalary: value,
  canGiveStaffAdvance: value,
  canPayStaffSalary: value,
  canEditStaffEntries: value,
  canDeleteStaffEntries: value,
});

export const ROLE_PERMISSIONS: Record<UserRole, RolePermissions> = {
  admin: {
    canEditItems: true,
    canDeleteItems: true,
    canOpenProductDetail: true,
    canEditRecipes: true,
    canDeleteRecipes: true,
    canProduceBatch: true,
    canAdjustStock: true,
    canViewCostPerUnit: true,
    canViewTotalAssetValue: true,
    canViewFinances: true,
    canViewShelfOption: true,
    canViewBatchProductionOption: true,
    canViewAuditReports: true,
    canViewStockMovementsOption: true,
    canViewRolesAccessOption: true,
    canExportExcel: true,
    canSubmitAuditRequests: true,
    canAuditRequests: true,
    canManageUsers: true,
    ...tradePermissions(true),
    ...staffPermissions(true),
    canManageRides: true,
    canManageCashBank: true,
    changeWindow: 'none',
    canChangeOthersEntries: true,
  },
  manager: {
    canEditItems: true,
    canDeleteItems: true,
    canOpenProductDetail: true,
    canEditRecipes: true,
    canDeleteRecipes: true,
    canProduceBatch: true,
    canAdjustStock: true,
    canViewCostPerUnit: true,
    canViewTotalAssetValue: true,
    canViewFinances: true,
    canViewShelfOption: true,
    canViewBatchProductionOption: true,
    canViewAuditReports: true,
    canViewStockMovementsOption: true,
    canViewRolesAccessOption: true,
    canExportExcel: true,
    canSubmitAuditRequests: true,
    canAuditRequests: true,
    canManageUsers: false,
    ...tradePermissions(true),
    ...staffPermissions(false),
    canManageRides: false,
    canManageCashBank: false,
    changeWindow: 'none',
    canChangeOthersEntries: true,
  },
  staff: {
    canEditItems: false,
    canDeleteItems: false,
    canOpenProductDetail: true,
    canEditRecipes: false,
    canDeleteRecipes: false,
    canProduceBatch: true,
    canAdjustStock: true,
    canViewCostPerUnit: false,
    canViewTotalAssetValue: false,
    canViewFinances: false,
    canViewShelfOption: true,
    canViewBatchProductionOption: true,
    canViewAuditReports: true,
    canViewStockMovementsOption: true,
    canViewRolesAccessOption: false,
    canExportExcel: true,
    canSubmitAuditRequests: true,
    canAuditRequests: false,
    canManageUsers: false,
    ...tradePermissions(false),
    ...staffPermissions(false),
    canManageRides: false,
    canManageCashBank: false,
    canViewPurchaseOption: true,
    canReceivePurchase: true,
    changeWindow: '2h',
    canChangeOthersEntries: false,
  },
  viewer: {
    canEditItems: false,
    canDeleteItems: false,
    canOpenProductDetail: false,
    canEditRecipes: false,
    canDeleteRecipes: false,
    canProduceBatch: false,
    canAdjustStock: false,
    canViewCostPerUnit: false,
    canViewTotalAssetValue: false,
    canViewFinances: false,
    canViewShelfOption: false,
    canViewBatchProductionOption: false,
    canViewAuditReports: true,
    canViewStockMovementsOption: true,
    canViewRolesAccessOption: false,
    canExportExcel: false,
    canSubmitAuditRequests: false,
    canAuditRequests: false,
    canManageUsers: false,
    ...tradePermissions(false),
    ...staffPermissions(false),
    canManageRides: false,
    canManageCashBank: false,
    changeWindow: '15m',
    canChangeOthersEntries: false,
  },
  driver: {
    canEditItems: false,
    canDeleteItems: false,
    canOpenProductDetail: false,
    canEditRecipes: false,
    canDeleteRecipes: false,
    canProduceBatch: false,
    canAdjustStock: false,
    canViewCostPerUnit: false,
    canViewTotalAssetValue: false,
    canViewFinances: false,
    canViewShelfOption: false,
    canViewBatchProductionOption: false,
    canViewAuditReports: false,
    canViewStockMovementsOption: false,
    canViewRolesAccessOption: false,
    canExportExcel: false,
    canSubmitAuditRequests: false,
    canAuditRequests: false,
    canManageUsers: false,
    ...tradePermissions(false),
    ...staffPermissions(false),
    canManageRides: false,
    canManageCashBank: false,
    changeWindow: '15m',
    canChangeOthersEntries: false,
  },
};

export const VALID_CHANGE_WINDOWS: ChangeWindow[] = ['15m', '1h', '2h', 'eod', '24h', 'none'];

export type BooleanPermissionKey = Exclude<keyof RolePermissions, 'changeWindow'>;

export const BOOLEAN_PERMISSION_KEYS = (
  Object.keys(ROLE_PERMISSIONS.admin) as (keyof RolePermissions)[]
).filter((k): k is BooleanPermissionKey => k !== 'changeWindow');

export const ALL_PERMISSION_KEYS = BOOLEAN_PERMISSION_KEYS;

export function resolveRolePermissions(
  roleId: string,
  savedPermissionsMap?: Record<string, Partial<RolePermissions> | undefined> | null,
  customRoles?: RoleDefinition[]
): RolePermissions {
  if (roleId === 'admin') {
    return { ...ROLE_PERMISSIONS.admin };
  }
  if (roleId === 'driver') {
    return { ...ROLE_PERMISSIONS.driver };
  }

  const builtInDefaults = ROLE_PERMISSIONS[roleId as keyof typeof ROLE_PERMISSIONS];
  const customDef = customRoles?.find((r) => r.id === roleId);
  const saved = savedPermissionsMap?.[roleId];

  const resolved = {} as RolePermissions;
  for (const key of BOOLEAN_PERMISSION_KEYS) {
    const savedVal = saved?.[key];
    if (typeof savedVal === 'boolean') {
      resolved[key] = savedVal;
      continue;
    }
    const customVal = customDef?.permissions?.[key];
    if (typeof customVal === 'boolean') {
      resolved[key] = customVal;
      continue;
    }
    const defaultVal = builtInDefaults?.[key];
    resolved[key] = typeof defaultVal === 'boolean' ? defaultVal : false;
  }

  const savedWin = saved?.changeWindow;
  const customWin = customDef?.permissions?.changeWindow;
  const defaultWin = builtInDefaults?.changeWindow;
  resolved.changeWindow = VALID_CHANGE_WINDOWS.includes(savedWin as ChangeWindow)
    ? (savedWin as ChangeWindow)
    : VALID_CHANGE_WINDOWS.includes(customWin as ChangeWindow)
    ? (customWin as ChangeWindow)
    : VALID_CHANGE_WINDOWS.includes(defaultWin as ChangeWindow)
    ? (defaultWin as ChangeWindow)
    : '2h';

  return resolved;
}

export interface RoleDefinition {
  id: string;
  title: string;
  desc: string;
  badge: string;
  color: string;
  isSystem?: boolean;
  permissions: RolePermissions;
}

export const DEFAULT_ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    id: 'admin',
    title: 'Administrator / Owner',
    desc: 'Complete control: item catalog, BOMs, costs, margins, and user role assignments.',
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    color: 'emerald',
    isSystem: true,
    permissions: ROLE_PERMISSIONS.admin,
  },
  {
    id: 'manager',
    title: 'Production & Inventory Manager',
    desc: 'Can create items, build BOMs, execute batch runs, adjust stock, and review reports.',
    badge: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    color: 'indigo',
    isSystem: true,
    permissions: ROLE_PERMISSIONS.manager,
  },
  {
    id: 'staff',
    title: 'Production Staff',
    desc: 'Can execute BOM production batches, record stock in/out, and check inventory levels.',
    badge: 'bg-amber-100 text-amber-800 border-amber-200',
    color: 'amber',
    isSystem: true,
    permissions: ROLE_PERMISSIONS.staff,
  },
  {
    id: 'viewer',
    title: 'Auditor & Read-Only Viewer',
    desc: 'Safe read-only access to view current stock quantities and movement audit logs.',
    badge: 'bg-slate-100 text-slate-800 border-slate-200',
    color: 'slate',
    isSystem: true,
    permissions: ROLE_PERMISSIONS.viewer,
  },
  {
    id: 'driver',
    title: 'Driver',
    desc: 'Auto rickshaw driver: sees only My rides and Add ride.',
    badge: 'bg-sky-100 text-sky-800 border-sky-200',
    color: 'sky',
    isSystem: true,
    permissions: ROLE_PERMISSIONS.driver,
  },
];


// =========================================================================
// SALES & PURCHASE
// =========================================================================

export type PaymentMode = 'cash' | 'upi' | 'bank' | 'cheque' | 'advance' | 'other';
export type PaymentStatus = 'unpaid' | 'partly_paid' | 'paid' | 'refund_due';
export type ReturnStatus = 'none' | 'partly_returned' | 'fully_returned';

export interface PaymentEntry {
  id: string;
  amount: number;
  date: string; // yyyy-mm-dd
  mode: PaymentMode;
  note?: string;
  advanceId?: string;
  groupId?: string;
  recordedBy: string;
  recordedByName?: string;
  recordedAt: string;
  editedAt?: string;
}

export interface CustomerAdvanceUse {
  saleId: string;
  invoiceNumber: string;
  amount: number;
  date: string;
}

export interface CustomerAdvance {
  id: string;
  partyKey: string;
  partyName: string;
  partyPhone?: string;
  amount: number;
  remaining: number;
  mode: PaymentMode;
  date: string; // yyyy-mm-dd
  note?: string;
  uses: CustomerAdvanceUse[];
  /** True when this payment portion cleared the customer's opening balance (not spendable on bills) */
  forOpening?: boolean;
  /** Same id as the payment line it came from (links it to its Cash & Bank entry) */
  groupId?: string;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
}

export interface PartyInfo {
  name: string;
  phone?: string;
  gstin?: string;
  address?: string;
}

export interface SaleLine {
  itemId: string;
  itemName: string;
  sku?: string;
  unit: string;
  quantity: number;
  rate: number; // selling rate per unit, before discount & GST
  discountPct: number;
  gstPct: number;
  taxable: number; // qty × rate − discount
  gstAmount: number;
  amount: number; // taxable + GST
  costPrice: number; // item unit cost at the time of sale (for profit)
}

export type SaleStatus = 'confirmed' | 'dispatched' | 'delivered' | 'cancelled';

export interface Sale {
  id: string;
  invoiceNumber: string; // INV-2026-0001
  status: SaleStatus;
  customer: PartyInfo;
  lines: SaleLine[];
  subtotal: number; // sum of taxable
  gstTotal: number;
  grandTotal: number;
  vehicleNumber?: string;
  trackingNumber?: string;
  notes?: string;
  payments: PaymentEntry[];
  amountPaid: number;
  refunds: PaymentEntry[];
  refundedTotal: number;
  returnedQty: Record<string, number>; // itemId -> qty returned so far
  returnsTotal: number; // value of credit notes
  returnStatus: ReturnStatus;
  paymentStatus: PaymentStatus;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
  dispatchedAt?: string;
  deliveredAt?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelReason?: string;
}

export interface TradeReturnLine {
  itemId: string;
  itemName: string;
  unit: string;
  quantity: number;
  rate: number;
  discountPct: number;
  gstPct: number;
  taxable: number;
  gstAmount: number;
  amount: number;
}

export type SalesReturnCondition = 'good' | 'damaged';

export interface SalesReturn {
  id: string;
  returnNumber: string; // SR-2026-0001
  saleId: string;
  invoiceNumber: string;
  freeReturn?: boolean;
  returnNo?: string;
  customerName: string;
  customerPhone?: string;
  customerKey?: string;
  savedCustomerId?: string;
  lines: TradeReturnLine[];
  total: number;
  reason: string;
  condition: SalesReturnCondition;
  date: string;
  notes?: string;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt?: string;
  updatedBy?: string;
  updatedByName?: string;
}

export type BatteryCheckStatus =
  | 'checking'
  | 'ok_returned'
  | 'replaced'
  | 'repaired_returned'
  | 'taken_back';

export interface BatteryCheck {
  id: string;
  partyName: string;
  partyPhone: string;
  itemId: string;
  itemName: string;
  quantity: number;
  serial?: string;
  problem: string;
  receivedAt: string;
  status: BatteryCheckStatus;
  resultNote?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  linkedSaleIds?: string[];
  creditAmount?: number;
  createdBy: string;
  createdByName?: string;
}

export interface PurchaseLine {
  itemId: string;
  itemName: string;
  sku?: string;
  unit: string;
  quantity: number; // ordered
  rate: number; // purchase rate per unit before GST
  gstPct: number;
  taxable: number;
  gstAmount: number;
  amount: number;
}

export interface PurchaseReceipt {
  id: string;
  billNumber?: string;
  billDate?: string;
  lines: { itemId: string; itemName: string; quantity: number }[];
  receivedBy: string;
  receivedByName?: string;
  receivedAt: string;
}

export type PurchaseStatus = 'ordered' | 'partly_received' | 'received' | 'cancelled';

export interface Purchase {
  id: string;
  poNumber: string; // PO-2026-0001
  status: PurchaseStatus;
  supplier: PartyInfo;
  expectedDate?: string;
  notes?: string;
  lines: PurchaseLine[];
  subtotal: number;
  gstTotal: number;
  grandTotal: number;
  receivedQty: Record<string, number>;
  receipts: PurchaseReceipt[];
  payments: PaymentEntry[];
  amountPaid: number;
  refunds: PaymentEntry[];
  refundedTotal: number;
  returnedQty: Record<string, number>;
  returnsTotal: number;
  returnStatus: ReturnStatus;
  paymentStatus: PaymentStatus;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelReason?: string;
}

export interface PurchaseReturn {
  id: string;
  returnNumber: string; // PR-2026-0001
  purchaseId: string;
  poNumber: string;
  supplierName: string;
  lines: TradeReturnLine[];
  total: number;
  reason: string;
  vehicleNumber?: string;
  date: string;
  notes?: string;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
}

// =========================================================================
// RIDES (Auto rickshaw drivers, transport stops & month-end payments)
// =========================================================================

export interface RideStop {
  transportId: string;
  transportName: string;
  parcels: number; // whole number >= 1
}

export type RideStatus = 'pending' | 'approved' | 'rejected';

export interface Ride {
  id: string;
  driverUid: string;
  driverName: string;
  rideDate: string; // YYYY-MM-DD (Asia/Kolkata)
  rideDateTs: any; // Firestore Timestamp of 00:00 IST on rideDate
  month: string; // YYYY-MM
  stops: RideStop[];
  totalParcels: number;
  charge: number; // whole rupees > 0
  status: RideStatus;
  addedByUid: string;
  addedByName: string;
  addedAt: any; // Firestore serverTimestamp
  editedAt?: any; // Firestore serverTimestamp when driver edits a pending ride
  decidedByUid?: string;
  decidedByName?: string;
  decidedAt?: any; // Firestore serverTimestamp
}

export interface RideTransport {
  id: string;
  name: string;
  nameLower: string;
  createdByUid: string;
  createdByName: string;
  createdAt: any; // Firestore serverTimestamp
}

export type DriverPaymentType = 'payment' | 'advance';
export type DriverPaymentMode = 'cash' | 'upi' | 'bank';

export interface DriverPayment {
  id: string;
  driverUid: string;
  driverName: string;
  type: DriverPaymentType;
  amount: number;
  mode: DriverPaymentMode;
  date: string; // YYYY-MM-DD (Asia/Kolkata)
  month: string; // YYYY-MM (the month this payment is for)
  note?: string;
  createdByUid: string;
  createdByName: string;
  createdAt: any; // Firestore serverTimestamp
}

export type RideDaysBack = 1 | 2 | 3 | 7;

export interface RideSettings {
  driverDaysBack: RideDaysBack;
  updatedByUid?: string;
  updatedByName?: string;
  updatedAt?: any; // Firestore serverTimestamp
}
