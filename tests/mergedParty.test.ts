import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCustomerAccounts } from '../src/components/trade/customerKhata';
import { buildSupplierSummaries } from '../src/components/trade/supplierKhata';
import {
  buildDirectoryAccounts,
  buildUnifiedParties,
  canCreatePartyRole,
  canLinkRolePair,
  computeLegacyMatchedLinks,
  findCrossRoleNameConflict,
  getDuplicateAccountKeys,
  getLinkableTargetRoles,
  planPartyLinkMutation,
  toPartyLinkMember,
} from '../src/components/trade/partyDirectory';
import { buildMergedPartyPageData, formatNetBadge } from '../src/components/trade/mergedPartyLedger';
import { buildCombinedLedgerRows } from '../src/utils/tradeDocuments';
import { buildSupplierStatementRows } from '../src/components/trade/supplierKhata';
import type {
  Purchase,
  PurchaseReturn,
  Ride,
  DriverPayment,
  Sale,
  SalesReturn,
  CustomerAdvance,
  RolePermissions,
} from '../src/types/inventory';
import type { StaffEntry } from '../src/components/StaffView';

test('formatNetBadge renders DB (rose), CR (amber), and ₹0 (neutral) in Indian grouping', () => {
  assert.deepEqual(formatNetBadge(12000), { text: '₹12,000 DB', tone: 'rose' });
  assert.deepEqual(formatNetBadge(-85930), { text: '₹85,930 CR', tone: 'amber' });
  assert.deepEqual(formatNetBadge(0), { text: '₹0', tone: 'neutral' });
  assert.deepEqual(formatNetBadge(0.004), { text: '₹0', tone: 'neutral' });
});

test('Merged Customer + Supplier ledger matches top card net balance and stats', () => {
  const sales: Sale[] = [
    {
      id: 's1',
      invoiceNumber: 'INV-2026-0010',
      customer: { name: 'Saraswati Battery', phone: '9876543210' },
      lines: [
        { itemId: 'i1', itemName: 'WB.40Z', unit: 'pcs', quantity: 30, rate: 1700, discountPct: 0, gstPct: 0, taxable: 51000, gstAmount: 0, amount: 51000, costPrice: 1200 },
      ],
      subtotal: 51000,
      gstTotal: 0,
      grandTotal: 51000,
      amountPaid: 20000,
      refundedTotal: 0,
      returnsTotal: 0,
      returnedQty: {},
      payments: [
        { id: 'sp1', amount: 20000, mode: 'upi', date: '2026-11-05', note: 'INV-2026-0010', recordedBy: 'u1', recordedByName: 'Admin', recordedAt: '2026-11-05T10:00:00Z' },
      ],
      refunds: [],
      status: 'delivered',
      paymentStatus: 'partly_paid',
      returnStatus: 'none',
      notes: 'Memo / Bill No: 1196 • Bill Date: 2026-11-02',
      createdAt: '2026-11-02T09:00:00Z',
      updatedAt: '2026-11-02T09:00:00Z',
      createdBy: 'u1',
      createdByName: 'Admin',
    },
  ];
  const salesReturns: SalesReturn[] = [
    {
      id: 'sr1',
      returnNumber: 'SR-2026-0001',
      saleId: 's1',
      invoiceNumber: 'INV-2026-0010',
      customerName: 'Saraswati Battery',
      customerPhone: '9876543210',
      date: '2026-11-06',
      lines: [{ itemId: 'i1', itemName: 'WB.40Z', unit: 'pcs', quantity: 2, rate: 1700, discountPct: 0, gstPct: 0, taxable: 3400, gstAmount: 0, amount: 3400 }],
      total: 3400,
      reason: 'Damaged',
      condition: 'damaged',
      createdAt: '2026-11-06T12:00:00Z',
      createdBy: 'u1',
      createdByName: 'Admin',
    },
  ];
  // Update sale returnsTotal to match return
  sales[0].returnsTotal = 3400;

  const advances: CustomerAdvance[] = [
    {
      id: 'adv1',
      partyKey: 'phone:9876543210',
      partyName: 'Saraswati Battery',
      partyPhone: '9876543210',
      amount: 5000,
      remaining: 5000,
      date: '2026-11-07',
      mode: 'cash',
      uses: [],
      createdAt: '2026-11-07T11:00:00Z',
      createdBy: 'u1',
      createdByName: 'Admin',
    },
  ];

  const purchases: Purchase[] = [
    {
      id: 'p1',
      poNumber: 'PO-2026-0021',
      supplier: { name: '  saraswati   battery ', phone: '+91 9876543210' },
      lines: [
        { itemId: 'r1', itemName: 'Lead Plate', unit: 'kg', quantity: 100, rate: 1200, gstPct: 0, taxable: 120000, gstAmount: 0, amount: 120000 },
      ],
      subtotal: 120000,
      gstTotal: 0,
      grandTotal: 120000,
      amountPaid: 20000,
      refundedTotal: 0,
      returnsTotal: 0,
      receivedQty: { r1: 100 },
      returnedQty: {},
      receipts: [{ id: 'rec1', receivedAt: '2026-11-03T10:00:00Z', receivedBy: 'u1', receivedByName: 'Admin', billNumber: '412', billDate: '2026-11-03', lines: [{ itemId: 'r1', itemName: 'Lead Plate', quantity: 100 }] }],
      payments: [
        { id: 'pp1', amount: 20000, mode: 'bank', date: '2026-11-08', note: 'NEFT', recordedBy: 'u1', recordedByName: 'Admin', recordedAt: '2026-11-08T10:00:00Z' },
      ],
      refunds: [],
      status: 'received',
      paymentStatus: 'partly_paid',
      returnStatus: 'none',
      createdAt: '2026-11-03T10:00:00Z',
      updatedAt: '2026-11-03T10:00:00Z',
      createdBy: 'u1',
      createdByName: 'Admin',
    },
  ];

  const purchaseReturns: PurchaseReturn[] = [];

  const customerAccounts = buildCustomerAccounts(sales, salesReturns, advances, [
    { id: 'sc1', name: 'Saraswati Battery', nameKey: 'saraswati battery', phone: '9876543210', openingDue: 10000, createdAt: '2026-01-01T00:00:00Z' },
  ]);
  const supplierList = buildSupplierSummaries(purchases, [
    { id: 'ss1', name: 'Saraswati Battery', nameKey: 'saraswati battery', phone: '9876543210', openingDue: -5000, createdAt: '2026-01-01T00:00:00Z' } as any,
  ]);

  // Without explicit links, same-name accounts are NOT auto-merged
  const unlinkedParties = buildUnifiedParties({
    customers: customerAccounts,
    suppliers: supplierList,
    drivers: [],
    staff: [],
    visibility: { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true, canSeeDriverAmounts: true, canSeeStaffAmounts: true },
  });
  assert.equal(unlinkedParties.length, 2);

  // Legacy migration computes the explicit link from previously matched accounts
  const legacyLinks = computeLegacyMatchedLinks({
    customers: customerAccounts,
    suppliers: supplierList,
    drivers: [],
    staff: [],
  });
  assert.equal(legacyLinks.length, 1);

  const parties = buildUnifiedParties({
    customers: customerAccounts,
    suppliers: supplierList,
    drivers: [],
    staff: [],
    links: legacyLinks,
    visibility: { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true, canSeeDriverAmounts: true, canSeeStaffAmounts: true },
  });

  assert.equal(parties.length, 1);
  const saraswati = parties[0];
  assert.deepEqual(saraswati.roles, ['customer', 'supplier']);
  assert.equal(saraswati.linkId, legacyLinks[0].id);

  const pageData = buildMergedPartyPageData(
    saraswati,
    { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true, canSeeDriverAmounts: true, canSeeStaffAmounts: true },
    { purchases, purchaseReturns, rides: [], driverPayments: [], staffEntries: [] }
  );

  // Opening: +10,000 (cust) - 5,000 (sup) = +5,000
  // +51,000 Sale (56,000)
  // -1,20,000 Purchase (-64,000)
  // -20,000 Cust pay (-84,000)
  // -3,400 SRet (-87,400)
  // -5,000 Cust advance (-92,400)
  // +20,000 Sup pay (-72,400)
  assert.equal(pageData.visibleNet, -72400);
  assert.equal(pageData.netDisplay.text, '₹72,400 CR');
  assert.equal(pageData.netDisplay.tone, 'amber');
  assert.equal(pageData.stats.sold, 51000);
  assert.equal(pageData.stats.bought, 120000);
  assert.equal(pageData.stats.bills, 2);

  // First row: Opening balance
  assert.equal(pageData.rows[0].isOpening, true);
  assert.equal(pageData.rows[0].rowKind, 'opening');
  assert.equal(pageData.rows[0].detail, 'Opening balance');
  assert.equal(pageData.rows[0].billAmount, 5000);
  assert.equal(pageData.rows[0].paidAmount, 0);
  assert.equal(pageData.rows[0].runningNet, 5000);

  // Customer payment row shows "Bank Account" (for upi) in PAID (green) and carries customerKhataRow
  const custPayRow = pageData.rows.find(
    (r) => r.rowKind === 'customer_payment' && r.paidAmount === 20000
  );
  assert.ok(custPayRow);
  assert.equal(custPayRow.detail, 'Bank Account');
  assert.equal(custPayRow.paidTone, 'emerald');
  assert.ok(custPayRow.customerKhataRow);

  // Customer cash advance shows "Cash" in PAID (green)
  const custAdvRow = pageData.rows.find((r) => r.rowKind === 'customer_advance');
  assert.ok(custAdvRow);
  assert.equal(custAdvRow.detail, 'Cash');
  assert.equal(custAdvRow.paidAmount, 5000);
  assert.equal(custAdvRow.paidTone, 'emerald');

  // Sale row shows "#1196 · WB.40Z × 30" in BILL (red)
  const saleRow = pageData.rows.find((r) => r.rowKind === 'sale');
  assert.ok(saleRow);
  assert.equal(saleRow.detail, '#1196 · WB.40Z × 30');
  assert.equal(saleRow.billAmount, 51000);
  assert.equal(saleRow.paidAmount, 0);

  // Purchase row shows "PO-2026-0021 · Lead Plate × 100" in PAID (amber)
  const purcRow = pageData.rows.find((r) => r.rowKind === 'purchase');
  assert.ok(purcRow);
  assert.equal(purcRow.detail, 'PO-2026-0021 · Lead Plate × 100');
  assert.equal(purcRow.paidAmount, 120000);
  assert.equal(purcRow.paidTone, 'amber');
  assert.equal(purcRow.billAmount, 0);

  // Sale return shows "Sale return SR-2026-0001 · WB.40Z × 2" in PAID (green)
  const sRetRow = pageData.rows.find((r) => r.rowKind === 'sale_return');
  assert.ok(sRetRow);
  assert.equal(sRetRow.detail, 'Sale return SR-2026-0001 · WB.40Z × 2');
  assert.equal(sRetRow.paidAmount, 3400);
  assert.equal(sRetRow.paidTone, 'emerald');

  // Supplier payment shows "Bank Account" in BILL (red) and carries purchasePayment handle
  const supPayRow = pageData.rows.find((r) => r.rowKind === 'supplier_payment');
  assert.ok(supPayRow);
  assert.equal(supPayRow.detail, 'Bank Account');
  assert.equal(supPayRow.billAmount, 20000);
  assert.equal(supPayRow.paidAmount, 0);
  assert.ok(supPayRow.purchasePayment);

  // Final running BAL equals top card net balance
  assert.equal(pageData.rows[pageData.rows.length - 1].runningNet, pageData.visibleNet);

  // Also matches combinedStatementPdf's buildCombinedLedgerRows closing balance
  const pdfRows = buildCombinedLedgerRows({
    customerRows: saraswati.customerAccount!.khataRows,
    supplierRows: buildSupplierStatementRows(saraswati.supplierSummary!, purchases, purchaseReturns),
  });
  assert.equal(pdfRows[pdfRows.length - 1].balanceAfter, pageData.visibleNet);
});

test('4-role person enforces Driver/Staff permission privacy in net and ledger', () => {
  const rides: Ride[] = [
    {
      id: 'r1',
      driverUid: 'd1',
      driverName: 'Ramesh Patel',
      rideDate: '2026-11-10',
      rideDateTs: null,
      month: '2026-11',
      stops: [{ transportId: 't1', transportName: 'VRL', parcels: 5 }],
      totalParcels: 5,
      charge: 800,
      status: 'approved',
      addedAt: null,
      addedByUid: 'd1',
      addedByName: 'Ramesh Patel',
    },
  ];
  const driverPayments: DriverPayment[] = [
    {
      id: 'dp1',
      driverUid: 'd1',
      driverName: 'Ramesh Patel',
      type: 'payment',
      amount: 300,
      mode: 'cash',
      date: '2026-11-11',
      month: '2026-11',
      note: '',
      createdByUid: 'u1',
      createdByName: 'Owner',
      createdAt: null,
    },
  ];
  const staffEntries: StaffEntry[] = [
    { id: 'se1', staffId: 'st1', kind: 'salary', date: '2026-11-12', month: '2026-11', amount: 15000, createdAt: '2026-11-12T10:00:00Z' },
    { id: 'se2', staffId: 'st1', kind: 'advance', date: '2026-11-14', amount: 4000, mode: 'cash', createdAt: '2026-11-14T10:00:00Z' },
  ];

  const customerAccounts = buildCustomerAccounts([], [], [], [
    { id: 'sc1', name: 'Ramesh Patel', nameKey: 'ramesh patel', openingDue: 2000, createdAt: '2026-01-01T00:00:00Z' },
  ]);

  const drivers = [{ uid: 'd1', name: 'Ramesh Patel', due: 500 }];
  const staff = [{ id: 'st1', name: 'Ramesh Patel', toPay: 11000 }];

  const links = computeLegacyMatchedLinks({
    customers: customerAccounts,
    suppliers: [],
    drivers,
    staff,
  });

  const parties = buildUnifiedParties({
    customers: customerAccounts,
    suppliers: [],
    drivers,
    staff,
    links,
    visibility: { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true, canSeeDriverAmounts: true, canSeeStaffAmounts: true },
  });

  const p = parties[0];
  assert.deepEqual(p.roles, ['customer', 'driver', 'staff']);

  // Owner (with Staff & Rides permission): 2000 - 500 - 11000 = -9500 (₹9,500 CR)
  const fullData = buildMergedPartyPageData(
    p,
    { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true, canSeeDriverAmounts: true, canSeeStaffAmounts: true },
    { purchases: [], purchaseReturns: [], rides, driverPayments, staffEntries }
  );
  assert.equal(fullData.visibleNet, -9500);
  assert.equal(fullData.netDisplay.text, '₹9,500 CR');
  assert.equal(fullData.rows[fullData.rows.length - 1].runningNet, -9500);
  assert.ok(fullData.rows.some((r) => r.rowKind === 'ride'));
  assert.ok(fullData.rows.some((r) => r.rowKind === 'salary'));

  // Restricted user (no Rides, no Staff salary): Driver & Staff excluded from net & ledger
  const restrictedData = buildMergedPartyPageData(
    p,
    { canSeeCustomerAmounts: true, canSeeSupplierAmounts: true, canSeeDriverAmounts: false, canSeeStaffAmounts: false },
    { purchases: [], purchaseReturns: [], rides, driverPayments, staffEntries }
  );
  assert.equal(restrictedData.visibleNet, 2000);
  assert.equal(restrictedData.netDisplay.text, '₹2,000 DB');
  assert.equal(restrictedData.rows[restrictedData.rows.length - 1].runningNet, 2000);
  assert.equal(
    restrictedData.rows.some((r) => r.rowKind === 'ride' || r.rowKind === 'salary'),
    false
  );
});

test('Phone conflict prevents legacy migration from linking different people with same name', () => {
  const customerAccounts = buildCustomerAccounts([], [], [], [
    { id: 'c1', name: 'Keyur Bhai', nameKey: 'keyur bhai', phone: '9825011111', openingDue: 1000, createdAt: '2026-01-01T00:00:00Z' },
  ]);
  const supplierList = buildSupplierSummaries([], [
    { id: 's1', name: 'Keyur Bhai', nameKey: 'keyur bhai', phone: '9825099999', openingDue: -2000 },
  ]);
  const legacyLinks = computeLegacyMatchedLinks({
    customers: customerAccounts,
    suppliers: supplierList,
    drivers: [],
    staff: [],
  });
  assert.equal(legacyLinks.length, 0);

  const parties = buildUnifiedParties({
    customers: customerAccounts,
    suppliers: supplierList,
    drivers: [],
    staff: [],
    links: legacyLinks,
  });
  assert.equal(parties.length, 2);
  assert.equal(parties[0].roles.length, 1);
  assert.equal(parties[1].roles.length, 1);
});

test('Explicit link merges accounts even with different names and phones', () => {
  const customerAccounts = buildCustomerAccounts([], [], [], [
    { id: 'c1', name: 'Om Plastic', nameKey: 'om plastic', phone: '9825011111', openingDue: 3000, createdAt: '2026-01-01T00:00:00Z' },
  ]);
  const supplierList = buildSupplierSummaries([], [
    { id: 's1', name: 'Om Plastics Trading', nameKey: 'om plastics trading', phone: '9825099999', openingDue: -1200 },
  ]);

  const parties = buildUnifiedParties({
    customers: customerAccounts,
    suppliers: supplierList,
    drivers: [],
    staff: [],
    links: [
      {
        id: 'lnk_1',
        createdAt: '2026-01-01T00:00:00Z',
        members: [
          { role: 'customer', accountId: 'c1', name: 'Om Plastic' },
          { role: 'supplier', accountId: 's1', name: 'Om Plastics Trading' },
        ],
      },
    ],
  });

  assert.equal(parties.length, 1);
  assert.equal(parties[0].linkId, 'lnk_1');
  assert.deepEqual(parties[0].roles, ['customer', 'supplier']);
  assert.equal(parties[0].netBalance, 1800);
});

test('findCrossRoleNameConflict blocks exact normalized matches across all 4 lists and allows near names', () => {
  const customerAccounts = buildCustomerAccounts([], [], [], [
    { id: 'c1', name: 'Om Plastic', nameKey: 'om plastic', openingDue: 0, createdAt: '2026-01-01T00:00:00Z' },
  ]);
  const supplierList = buildSupplierSummaries([], [
    { id: 's1', name: 'Shree Battery', nameKey: 'shree battery', openingDue: 0 },
  ]);
  const accounts = buildDirectoryAccounts(
    {
      customers: customerAccounts,
      suppliers: supplierList,
      drivers: [{ uid: 'd1', name: 'Mahesh Auto', due: 0 }],
      staff: [{ id: 'st1', name: 'Kiran Patel', toPay: 0 }],
    },
    []
  );

  // Exact normalized matches (case, trim, extra spaces) are blocked across all 4 lists
  const cHit = findCrossRoleNameConflict('  om   PLASTIC ', accounts);
  assert.ok(cHit);
  assert.equal(cHit.role, 'customer');
  assert.equal(cHit.message, 'This name is already used by Customer. Use a different name.');

  const sHit = findCrossRoleNameConflict('shree battery', accounts);
  assert.ok(sHit);
  assert.equal(sHit.role, 'supplier');
  assert.equal(sHit.message, 'This name is already used by Supplier. Use a different name.');

  const dHit = findCrossRoleNameConflict('MAHESH  AUTO', accounts);
  assert.ok(dHit);
  assert.equal(dHit.role, 'driver');
  assert.equal(dHit.message, 'This name is already used by Driver. Use a different name.');

  const stHit = findCrossRoleNameConflict('kiran patel', accounts);
  assert.ok(stHit);
  assert.equal(stHit.role, 'staff');
  assert.equal(stHit.message, 'This name is already used by Staff. Use a different name.');

  // Near names are allowed
  assert.equal(findCrossRoleNameConflict('Om Plastics', accounts), null);
  assert.equal(findCrossRoleNameConflict('Shree Batteries', accounts), null);

  // Editing self is excluded
  assert.equal(
    findCrossRoleNameConflict('Om Plastic', accounts, {
      excludeRole: 'customer',
      excludeAccountId: 'c1',
    }),
    null
  );
});

test('getDuplicateAccountKeys flags unlinked duplicate names and ignores explicitly linked pairs', () => {
  const customerAccounts = buildCustomerAccounts([], [], [], [
    { id: 'c1', name: 'Keyur Bhai', nameKey: 'keyur bhai', phone: '9825011111', openingDue: 0, createdAt: '2026-01-01T00:00:00Z' },
    { id: 'c2', name: 'Saraswati Battery', nameKey: 'saraswati battery', openingDue: 0, createdAt: '2026-01-01T00:00:00Z' },
  ]);
  const supplierList = buildSupplierSummaries([], [
    { id: 's1', name: 'Keyur Bhai', nameKey: 'keyur bhai', phone: '9825099999', openingDue: 0 },
    { id: 's2', name: 'Saraswati Battery', nameKey: 'saraswati battery', openingDue: 0 },
  ]);

  const accounts = buildDirectoryAccounts(
    {
      customers: customerAccounts,
      suppliers: supplierList,
      drivers: [],
      staff: [],
    },
    [
      {
        id: 'lnk_saraswati',
        createdAt: '2026-01-01T00:00:00Z',
        members: [
          { role: 'customer', accountId: 'c2', name: 'Saraswati Battery' },
          { role: 'supplier', accountId: 's2', name: 'Saraswati Battery' },
        ],
      },
    ]
  );

  const dups = getDuplicateAccountKeys(accounts);
  assert.equal(dups.has('customer:c1'), true);
  assert.equal(dups.has('supplier:s1'), true);
  assert.equal(dups.has('customer:c2'), false);
  assert.equal(dups.has('supplier:s2'), false);
});

test('planPartyLinkMutation handles create, append, merge, and same-role rejection', () => {
  const cust = toPartyLinkMember({ role: 'customer', accountId: 'c1', name: 'A' });
  const sup = toPartyLinkMember({ role: 'supplier', accountId: 's1', name: 'A Sup' });
  const drv = toPartyLinkMember({ role: 'driver', accountId: 'd1', name: 'A Drv' });
  const cust2 = toPartyLinkMember({ role: 'customer', accountId: 'c2', name: 'B' });

  // Create new link
  const m1 = planPartyLinkMutation([], cust, sup);
  assert.equal(m1.kind, 'create');
  if (m1.kind === 'create') {
    assert.equal(m1.members.length, 2);
  }

  // Append 3rd role to existing link
  const existing = [{ id: 'lnk_1', createdAt: '2026-01-01T00:00:00Z', members: [cust, sup] }];
  const m2 = planPartyLinkMutation(existing, sup, drv);
  assert.equal(m2.kind, 'update');
  if (m2.kind === 'update') {
    assert.equal(m2.targetLinkId, 'lnk_1');
    assert.equal(m2.members.length, 3);
    assert.deepEqual(m2.deleteLinkIds, []);
  }

  // Reject linking two accounts of the same role
  const m3 = planPartyLinkMutation(existing, sup, cust2);
  assert.equal(m3.kind, 'error');
});

test('Role link and add-role permission helpers enforce owner or both-roles access', () => {
  const salesOnly = {
    canEditSales: true,
    canCreateSales: true,
  } as RolePermissions;
  const salesAndPurchase = {
    canEditSales: true,
    canEditPurchase: true,
  } as RolePermissions;
  const paymentOnlyBoth = {
    canRecordPayments: true,
    canRecordPurchasePayments: true,
  } as RolePermissions;

  // Owner can always link and add any second role
  assert.equal(canLinkRolePair('customer', 'supplier', 'admin', {} as RolePermissions), true);
  assert.equal(canCreatePartyRole('customer', 'admin', {} as RolePermissions), true);
  assert.equal(canCreatePartyRole('supplier', 'admin', {} as RolePermissions), true);

  // Sales-only user cannot link Customer + Supplier or create Supplier
  assert.equal(canLinkRolePair('customer', 'supplier', 'staff', salesOnly), false);
  assert.deepEqual(getLinkableTargetRoles('customer', 'staff', salesOnly), []);
  assert.equal(canCreatePartyRole('supplier', 'staff', salesOnly), false);

  // User with edit Sales & edit Purchase permissions can link Customer + Supplier and create Supplier,
  // but cannot create a brand-new Customer without canCreateSales and cannot link Driver
  assert.equal(canLinkRolePair('customer', 'supplier', 'manager', salesAndPurchase), true);
  assert.equal(canLinkRolePair('customer', 'driver', 'manager', salesAndPurchase), false);
  assert.deepEqual(getLinkableTargetRoles('customer', 'manager', salesAndPurchase), ['supplier']);
  assert.equal(canCreatePartyRole('supplier', 'manager', salesAndPurchase), true);
  assert.equal(canCreatePartyRole('customer', 'manager', salesAndPurchase), false);

  // Payment-only user cannot link or create Customer/Supplier roles
  assert.equal(canLinkRolePair('customer', 'supplier', 'manager', paymentOnlyBoth), false);
  assert.equal(canCreatePartyRole('customer', 'manager', paymentOnlyBoth), false);
  assert.equal(canCreatePartyRole('supplier', 'manager', paymentOnlyBoth), false);
});

