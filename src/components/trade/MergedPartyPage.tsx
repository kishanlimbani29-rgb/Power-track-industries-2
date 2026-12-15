import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  FileText,
  Loader2,
  MessageCircle,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  Trash2,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useInventory } from '../../context/InventoryContext';
import { useTrade } from '../../context/TradeContext';
import { syncCashEntryFromPayment, useCashBank } from '../../hooks/useCashBank';
import { useUnifiedParties } from '../../hooks/useUnifiedParties';
import {
  CashEntry,
  CustomerAdvance,
  PaymentEntry,
  Purchase,
  PurchaseReturn,
  Ride,
  Sale,
  SalesReturn,
} from '../../types/inventory';
import { canChangeEntry, formatLockReason } from '../../utils/changeWindow';
import {
  formatINR,
  moneyPosition,
  round2,
} from '../../utils/tradeMath';
import {
  purchaseFileName,
  purchaseOrderPdf,
  purchaseTitle,
  saleBillNumber,
  saleInvoiceFileName,
  saleInvoicePdf,
  saleInvoiceTitle,
  StatementDateRange,
} from '../../utils/tradeDocuments';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { computeDriverDue, fmtRupees, istCurrentMonth } from '../../utils/ridesUtils';
import { findLinkedPayment } from '../cashbank/paymentLinkMatch';
import { RideDetailSheet } from '../rides/DriverRidesApp';
import { DriverRowSummary, PayDriverSheet } from '../rides/PayDriverSheet';
import { generateCombinedStatementPdf, prepareCombinedStatementData } from './combinedStatement';
import { CustomerAppCard } from './CustomerAppCard';
import {
  EditCustomerSheet,
  EditPaymentEntrySheet,
  EditPaymentGroupSheet,
  getInitials,
  groupFromRow,
  PaymentGroupPayload,
  PaymentTarget,
  RemovePaymentConfirmSheet,
  RemovePaymentGroupSheet,
  targetFromRow,
} from './CustomerAccountPage';
import { customerPhoneKey, getCustomerKey } from './customerKhata';
import { CustomerReceivePaymentPage } from './CustomerReceivePaymentPage';
import { MakePaymentsPage } from './MakePaymentsPage';
import {
  buildMergedPartyPageData,
  fmtLedgerDateDDMMYY,
  formatIndianMoney,
  MergedLedgerClickTarget,
  MergedLedgerRow,
} from './mergedPartyLedger';
import { NewSalePage } from './NewSalePage';
import {
  findUnifiedPartyForAccount,
  PARTY_ROLE_LABELS,
  PartyRole,
  UnifiedParty,
} from './partyDirectory';
import {
  EditSupplierPaymentSheet,
  EditSupplierSheet,
  NewPurchasePage,
  PurchaseDetailPage,
  PurchaseReturnDetailSheet,
} from './PurchaseSubViews';
import {
  SaleDetailPage,
  SalesReturnDetailSheet,
  saleBillDay,
  saleBillNo,
} from './SaleDetailModal';
import { ShareStatementSheet } from './ShareStatementSheet';
import {
  ConfirmDialog,
  ErrorBox,
  Field,
  fmtDate,
  inputCls,
  OpeningBalanceField,
  PdfButtons,
  PrimaryButton,
  Sheet,
} from './TradeUI';

export interface MergedPartyPageProps {
  party: UnifiedParty;
  backLabel: string;
  primaryRole?: PartyRole;
  onBack: () => void;
}

const ROLE_CHIP_CLS: Record<PartyRole, string> = {
  customer:
    'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800/70',
  supplier:
    'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/70',
  driver:
    'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800/70',
  staff:
    'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/70',
};

function buildWhatsAppPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

/** One Edit sheet for a party that is both Customer and Supplier: name, mobile, city, opening balance. */
const EditBothSheet: React.FC<{
  customer: NonNullable<UnifiedParty['customerAccount']>;
  supplier: NonNullable<UnifiedParty['supplierSummary']>;
  otherCustomerPhones: { name: string; phone: string }[];
  onClose: () => void;
  onSaved: () => void;
}> = ({ customer, supplier, otherCustomerPhones, onClose, onSaved }) => {
  const { updateCustomerDetails, saveSupplier } = useTrade();
  const custOpening = customer.openingDue || 0;
  const supOpening = supplier.openingDue || 0;
  const net = round2(custOpening + supOpening);
  const [obType, setObType] = useState<'cr' | 'db'>(net > 0 ? 'db' : 'cr');
  const [oldDue, setOldDue] = useState(Math.abs(net) > 0.009 ? String(Math.abs(net)) : '');
  const [phone, setPhone] = useState(customer.phone || supplier.phone || '');
  const [city, setCity] = useState(customer.address || supplier.address || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const phoneOwner =
    (customerPhoneKey(phone) &&
      otherCustomerPhones.find((p) => customerPhoneKey(p.phone) === customerPhoneKey(phone))?.name) ||
    '';

  const submit = async () => {
    if (phoneOwner) {
      setError(`This mobile number belongs to "${phoneOwner}".`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const amt = Math.max(0, Number(oldDue) || 0);
      const newNet = obType === 'db' ? amt : -amt;
      // The supplier keeps its own opening balance; the customer side takes the rest.
      const customerOpening = round2(newNet - supOpening);
      await updateCustomerDetails(
        customer.sales.map((s) => s.id),
        customer.advances.map((a) => a.id),
        {
          name: customer.name,
          phone: phone.trim(),
          address: city.trim(),
          gstin: customer.gstin || '',
        },
        customer.savedCustomerId,
        customerOpening
      );
      await saveSupplier({
        docId: supplier.savedId,
        details: {
          name: supplier.name,
          phone: phone.trim(),
          address: city.trim(),
          gstin: supplier.gstin || '',
        },
        openingDue: supOpening,
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save.');
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={Pencil}
      title="Edit"
      subtitle={customer.name}
      footer={
        <PrimaryButton tone="indigo" busy={busy} disabled={Boolean(phoneOwner)} onClick={submit}>
          Save
        </PrimaryButton>
      }
    >
      <Field label="Name">
        <input className={`${inputCls} bg-slate-50 text-slate-500`} value={customer.name} readOnly />
      </Field>
      <Field label="Mobile number">
        <input
          className={inputCls}
          inputMode="tel"
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value);
            setError(null);
          }}
          placeholder="Optional"
        />
      </Field>
      {phoneOwner && (
        <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          This mobile number belongs to "{phoneOwner}".
        </div>
      )}
      <Field label="City">
        <input className={inputCls} value={city} onChange={(e) => setCity(e.target.value)} placeholder="Optional" />
      </Field>
      <OpeningBalanceField type={obType} amount={oldDue} onType={setObType} onAmount={setOldDue} />
      <ErrorBox message={error} />
    </Sheet>
  );
};

export const MergedPartyPage: React.FC<MergedPartyPageProps> = ({
  party,
  backLabel,
  primaryRole: _primaryRole,
  onBack,
}) => {
  const { permissions, role, realUserUid, realUserName } = useAuth();
  const { showActionToast } = useInventory();
  const canCashBank = Boolean(permissions.canManageCashBank);
  const { accounts: cashAccounts, entries: cashEntries } = useCashBank(canCashBank);
  const {
    sales,
    customerAdvances,
    salesReturns,
    purchases,
    purchaseReturns,
    editSalePayment,
    deleteSalePayment,
    editCustomerAdvance,
    deleteCustomerAdvance,
    editCustomerPaymentGroup,
    editPurchasePayment,
    deletePurchasePayment,
    updateCustomerDetails,
    loadAllTrade,
  } = useTrade();

  useEffect(() => {
    loadAllTrade();
  }, [loadAllTrade]);

  const {
    parties: unifiedParties,
    customerAccounts,
    supplierList,
    loaded: unifiedLoaded,
    visibility,
    raw,
  } = useUnifiedParties();

  // Resolve live party from Firestore-backed unified directory so edits/payments refresh immediately
  const liveParty = useMemo(() => {
    return (
      unifiedParties.find((p) => p.id === party.id) ||
      (party.linkId ? unifiedParties.find((p) => p.linkId === party.linkId) : undefined) ||
      (party.customerAccount
        ? findUnifiedPartyForAccount(unifiedParties, {
            role: 'customer',
            key: party.customerAccount.key,
            savedId: party.customerAccount.savedCustomerId,
          })
        : null) ||
      (party.supplierSummary
        ? findUnifiedPartyForAccount(unifiedParties, {
            role: 'supplier',
            key: party.supplierSummary.key,
            savedId: party.supplierSummary.savedId,
          })
        : null) ||
      (party.driverItems[0]
        ? findUnifiedPartyForAccount(unifiedParties, {
            role: 'driver',
            uid: party.driverItems[0].uid,
          })
        : null) ||
      (party.staffItems[0]
        ? findUnifiedPartyForAccount(unifiedParties, {
            role: 'staff',
            id: party.staffItems[0].id,
          })
        : null) ||
      party
    );
  }, [unifiedParties, party]);

  const pageData = useMemo(
    () => buildMergedPartyPageData(liveParty, visibility, raw),
    [liveParty, visibility, raw]
  );

  const preparedCombined = useMemo(
    () => prepareCombinedStatementData(liveParty, visibility, raw),
    [liveParty, visibility, raw]
  );

  // Sub-screens / modals state
  const [receivePayOpen, setReceivePayOpen] = useState(false);
  const [paySupplierOpen, setPaySupplierOpen] = useState(false);
  const [newSaleOpen, setNewSaleOpen] = useState(false);
  const [newPurchaseOpen, setNewPurchaseOpen] = useState(false);
  const [payDriverOpen, setPayDriverOpen] = useState(false);

  const [editBothOpen, setEditBothOpen] = useState(false);
  const [editCustomerOpen, setEditCustomerOpen] = useState(false);
  const [editSupplierOpen, setEditSupplierOpen] = useState(false);

  const [detailSaleId, setDetailSaleId] = useState<string | null>(null);
  const [detailSaleReturn, setDetailSaleReturn] = useState<SalesReturn | null>(null);
  const [detailPurchaseId, setDetailPurchaseId] = useState<string | null>(null);
  const [detailPurchaseReturn, setDetailPurchaseReturn] = useState<PurchaseReturn | null>(null);
  const [detailRide, setDetailRide] = useState<Ride | null>(null);

  const [statementOpen, setStatementOpen] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  // Floating ⋮ menu state for customer & supplier payments
  type SupplierPaymentTarget = { purchase: Purchase; payment: PaymentEntry };
  const [menuState, setMenuState] = useState<{
    rowId: string;
    custTarget?: PaymentTarget | null;
    custGroup?: PaymentGroupPayload | null;
    supTarget?: SupplierPaymentTarget | null;
    canEdit: boolean;
    canRemove: boolean;
    top: number;
    right: number;
  } | null>(null);

  // Payment Edit / Remove sheets
  const [editingCustTarget, setEditingCustTarget] = useState<PaymentTarget | null>(null);
  const [editingCustGroup, setEditingCustGroup] = useState<PaymentGroupPayload | null>(null);
  const [removingCustTarget, setRemovingCustTarget] = useState<PaymentTarget | null>(null);
  const [removingCustGroup, setRemovingCustGroup] = useState<PaymentGroupPayload | null>(null);
  const [editingSupPayment, setEditingSupPayment] = useState<SupplierPaymentTarget | null>(null);
  const [removingSupPayment, setRemovingSupPayment] = useState<SupplierPaymentTarget | null>(null);

  useEffect(() => {
    if (!menuState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuState(null);
    };
    const onScroll = () => {
      if (document.body.style.position === 'fixed') return;
      setMenuState(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menuState]);

  const syncCustCashBank = async (
    groupId: string | undefined,
    change: { date?: string; amountDelta?: number; accountId?: string; entryId?: string }
  ) => {
    if ((!groupId && !change.entryId) || !canCashBank) return;
    const msg = await syncCashEntryFromPayment('customer_payment', groupId || '', change);
    if (msg) showActionToast('Payment changed, but Cash & Bank was not updated', msg, 'error');
  };

  const syncSupCashBank = async (
    groupId: string | undefined,
    change: { date?: string; amountDelta?: number }
  ) => {
    if (!groupId || !canCashBank) return;
    const msg = await syncCashEntryFromPayment('supplier_payment', groupId, change);
    if (msg) showActionToast('Payment changed, but Cash & Bank was not updated', msg, 'error');
  };

  const findCashEntryForGroup = (
    salePayments: { sale: Sale; payment: PaymentEntry }[],
    advances: CustomerAdvance[] = []
  ): CashEntry | null => {
    if (!canCashBank || cashEntries.length === 0) return null;
    const gids = [
      ...salePayments.map((x) => x.payment.groupId),
      ...advances.map((a) => a.groupId),
    ].filter(Boolean) as string[];
    const uniqueGid = gids.length > 0 && gids.every((g) => g === gids[0]) ? gids[0] : undefined;
    if (uniqueGid) {
      const byId = cashEntries.filter(
        (e) => e.linkType === 'customer_payment' && e.linkId === uniqueGid
      );
      if (byId.length === 1) return byId[0];
      if (byId.length > 1) return null;
    }

    const targetSalePayIds = new Set(salePayments.map((x) => `${x.sale.id}:${x.payment.id}`));
    const targetAdvIds = new Set(advances.map((a) => a.id));
    const matchedEntries: CashEntry[] = [];
    for (const ce of cashEntries) {
      if (ce.source !== 'payment' || ce.kind !== 'in') continue;
      const linked = findLinkedPayment(ce, {
        sales,
        customerAdvances,
        salesReturns,
        cashEntries,
      });
      if (!linked || linked.kind !== 'customer') continue;
      const linkedAdvIds = new Set(linked.advances.map((a) => a.id));
      if (linkedAdvIds.size !== targetAdvIds.size) continue;
      let advMatch = true;
      for (const id of targetAdvIds) {
        if (!linkedAdvIds.has(id)) {
          advMatch = false;
          break;
        }
      }
      if (!advMatch) continue;
      const linkedSalePayIds = new Set(
        linked.salePayments.map((x) => `${x.sale.id}:${x.payment.id}`)
      );
      if (linkedSalePayIds.size !== targetSalePayIds.size) continue;
      let allMatch = true;
      for (const k of targetSalePayIds) {
        if (!linkedSalePayIds.has(k)) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) matchedEntries.push(ce);
    }
    return matchedEntries.length === 1 ? matchedEntries[0] : null;
  };

  // Driver summary for PayDriverSheet when driver amount is visible & > 0
  const driverPaySummary = useMemo<DriverRowSummary | null>(() => {
    if (!liveParty.hasDriver || liveParty.driverItems.length === 0) return null;
    if (!visibility.canSeeDriverAmounts) return null;
    const primaryDriver = liveParty.driverItems[0];
    const uid = primaryDriver.uid;
    const dRides = raw.rides.filter((r) => r.driverUid === uid);
    const dPayments = raw.driverPayments.filter((p) => p.driverUid === uid);
    const currentMonth = istCurrentMonth();
    const ridesThisMonth = dRides.filter(
      (r) => r.status === 'approved' && r.month === currentMonth
    ).length;
    const due = computeDriverDue(dRides, dPayments);
    return {
      uid,
      name: primaryDriver.name || liveParty.name,
      ridesThisMonth,
      due,
      rides: dRides,
      payments: dPayments,
    };
  }, [liveParty, visibility.canSeeDriverAmounts, raw.rides, raw.driverPayments]);

  // Action permissions
  const canReceivePayment = Boolean(
    liveParty.hasCustomer && liveParty.customerAccount && permissions.canRecordPayments
  );
  const canPaySupplier = Boolean(
    liveParty.hasSupplier &&
      liveParty.supplierSummary &&
      permissions.canRecordPurchasePayments &&
      visibility.canSeeSupplierAmounts
  );
  const supplierBalanceToPay = liveParty.supplierSummary?.balanceToPay || 0;
  const canNewSale = Boolean(liveParty.hasCustomer && permissions.canCreateSales);
  const canNewPurchase = Boolean(liveParty.hasSupplier && permissions.canCreatePurchase);

  const canEditCustomer = Boolean(
    liveParty.hasCustomer && liveParty.customerAccount && permissions.canEditSales
  );
  const canEditSupplier = Boolean(
    liveParty.hasSupplier &&
      liveParty.supplierSummary &&
      (permissions.canEditPurchase || permissions.canCreatePurchase)
  );
  const canEditAny = canEditCustomer || canEditSupplier;

  const hasPhone = Boolean(liveParty.phone && liveParty.phone.replace(/\D/g, '').length >= 6);
  const showRemind = Boolean(liveParty.hasCustomer && pageData.visibleNet > 0.009);
  const showPayDriver = Boolean(
    driverPaySummary &&
      permissions.canManageRides &&
      visibility.canSeeDriverAmounts &&
      driverPaySummary.due > 0.009
  );

  const canEditCustPayments = Boolean(permissions.canEditPayments);
  const canDeleteCustPayments = Boolean(permissions.canDeletePayments);
  const canManageCustPayments = canEditCustPayments || canDeleteCustPayments;
  const canManageSupPayments = Boolean(
    permissions.canRecordPurchasePayments && visibility.canSeeSupplierAmounts
  );
  const canManagePayments = canManageCustPayments || canManageSupPayments;

  const openMenuForRow = (
    e: React.MouseEvent<HTMLButtonElement>,
    row: MergedLedgerRow
  ) => {
    e.stopPropagation();
    if (menuState?.rowId === row.id) {
      setMenuState(null);
      return;
    }

    let custTarget: PaymentTarget | null = null;
    let custGroup: PaymentGroupPayload | null = null;
    let supTarget: SupplierPaymentTarget | null = null;
    let canEdit = false;
    let canRemove = false;

    if (row.customerKhataRow && canManageCustPayments) {
      custTarget = targetFromRow(row.customerKhataRow);
      custGroup = groupFromRow(row.customerKhataRow);
      if (!custTarget && !custGroup) return;
      canEdit = canEditCustPayments;
      canRemove = canDeleteCustPayments;
    } else if (
      row.purchasePayment &&
      canManageSupPayments &&
      row.purchasePayment.purchase.status !== 'cancelled'
    ) {
      supTarget = row.purchasePayment;
      canEdit = true;
      canRemove = true;
    } else {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const menuHeight = (canEdit ? 40 : 0) + (canRemove ? 40 : 0) + 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow < menuHeight + 16
        ? Math.max(8, rect.top - menuHeight - 4)
        : rect.bottom + 4;
    const right = Math.max(8, window.innerWidth - rect.right);
    setMenuState({
      rowId: row.id,
      custTarget,
      custGroup,
      supTarget,
      canEdit,
      canRemove,
      top,
      right,
    });
  };

  // WhatsApp reminder
  const waHref = useMemo(() => {
    const custBills = (liveParty.customerAccount?.unpaidBills || [])
      .map((b) => saleBillNumber(b))
      .filter(Boolean)
      .map((no) => `#${no}`)
      .join(', ');
    const amtText = round2(pageData.visibleNet).toLocaleString('en-IN', {
      maximumFractionDigits: 2,
    });
    const msg = `Namaste ${liveParty.name}, your net balance with Power Track is ₹${amtText}${
      custBills ? ` (${custBills})` : ''
    }. Kindly pay. Thank you.`;
    const waPhone = buildWhatsAppPhone(liveParty.phone);
    return waPhone
      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
  }, [liveParty.name, liveParty.phone, liveParty.customerAccount, pageData.visibleNet]);

  const handleShareStatement = async (range: StatementDateRange) => {
    if (sharingPdf) return;
    setShareError(null);
    setSharingPdf(true);
    try {
      const safeName = liveParty.name.replace(/\s+/g, '_') || 'Party';
      const blob = generateCombinedStatementPdf(liveParty.name, preparedCombined, range);
      const fileName = `Statement_${safeName}.pdf`;
      const title = `${liveParty.name} — Statement`;

      await shareOrDownloadPdf(blob, fileName, title, 'share');
      setStatementOpen(false);
    } catch (e: any) {
      setShareError(e?.message || 'Could not generate statement PDF.');
    } finally {
      setSharingPdf(false);
    }
  };

  const handleOpenLedgerRow = (target: MergedLedgerClickTarget) => {
    if (!target) return;
    if (target.kind === 'sale') {
      setDetailSaleId(target.saleId);
    } else if (target.kind === 'sale_return') {
      setDetailSaleReturn(target.salesReturn);
    } else if (target.kind === 'purchase') {
      setDetailPurchaseId(target.purchaseId);
    } else if (target.kind === 'purchase_return') {
      setDetailPurchaseReturn(target.purchaseReturn);
    } else if (target.kind === 'ride') {
      setDetailRide(target.ride);
    }
  };

  const handleEditClick = () => {
    if (canEditCustomer && canEditSupplier) {
      setEditBothOpen(true);
    } else if (canEditCustomer) {
      setEditCustomerOpen(true);
    } else if (canEditSupplier) {
      setEditSupplierOpen(true);
    }
  };

  // Sub-page replacements: Receive Payment & New Sale
  if (receivePayOpen && liveParty.customerAccount) {
    return (
      <CustomerReceivePaymentPage
        customerKey={liveParty.customerAccount.key}
        customerAccounts={customerAccounts}
        onBack={() => setReceivePayOpen(false)}
      />
    );
  }

  if (newSaleOpen) {
    return (
      <NewSalePage
        initialCustomer={{
          name: liveParty.name,
          phone: liveParty.phone,
          address: liveParty.address,
          gstin: liveParty.gstin,
        }}
        customerAccounts={customerAccounts}
        onCancel={() => setNewSaleOpen(false)}
        onSaved={() => {
          setNewSaleOpen(false);
        }}
      />
    );
  }

  if (newPurchaseOpen) {
    return (
      <NewPurchasePage
        lowStock={false}
        initialSupplier={{
          name: liveParty.name,
          phone: liveParty.phone,
          address: liveParty.address,
          gstin: liveParty.gstin,
        }}
        supplierList={supplierList}
        purchases={purchases}
        showPrices={Boolean(visibility.canSeeSupplierAmounts)}
        onClose={() => setNewPurchaseOpen(false)}
        onSaved={(po, warning) => {
          setNewPurchaseOpen(false);
          showActionToast(
            'Purchase saved',
            warning ? `${po.supplier.name} · ${warning}` : `${po.supplier.name} · ${formatINR(po.grandTotal, false)}`,
            warning ? 'error' : 'success'
          );
        }}
      />
    );
  }

  const detailSale = detailSaleId ? sales.find((s) => s.id === detailSaleId) || null : null;
  const detailPurchase = detailPurchaseId
    ? purchases.find((p) => p.id === detailPurchaseId) || null
    : null;

  const netToneCls =
    pageData.netDisplay.tone === 'rose'
      ? 'text-rose-600 dark:text-rose-400'
      : pageData.netDisplay.tone === 'amber'
      ? 'text-amber-700 dark:text-amber-400'
      : 'text-slate-700 dark:text-slate-300';

  const hasPrimaryGrid = canReceivePayment || canPaySupplier || canNewSale || canNewPurchase;
  const hasSecondaryActions = hasPhone || canEditAny || showRemind || showPayDriver;

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-14">
      {/* Top Back Bar */}
      <div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 transition cursor-pointer py-1.5 min-h-[40px]"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          <span>{backLabel}</span>
        </button>
      </div>

      {!unifiedLoaded ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 py-14 flex items-center justify-center shadow-2xs">
          <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-[330px_minmax(0,1fr)] lg:grid-cols-[356px_minmax(0,1fr)] gap-4 items-start">
          {/* LEFT COLUMN: Top Card + Customer App Card */}
          <div className="space-y-4 min-w-0">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-4">
              {/* Party Header: Avatar + Wrapping Full Name + Role Tags + Net Balance */}
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                  <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/80 text-indigo-700 dark:text-indigo-300 font-bold text-xs lg:text-sm flex items-center justify-center shrink-0">
                    {getInitials(liveParty.name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h1 className="text-base lg:text-lg font-extrabold text-slate-900 dark:text-slate-100 leading-snug break-words">
                      {liveParty.name}
                    </h1>
                    <div className="flex flex-wrap items-center gap-1 mt-1.5">
                      {liveParty.roles.map((r) => (
                        <span
                          key={r}
                          className={`inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded-md border leading-none ${ROLE_CHIP_CLS[r]}`}
                        >
                          {PARTY_ROLE_LABELS[r]}
                        </span>
                      ))}
                    </div>
                    {(liveParty.city || liveParty.phone) && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-words">
                        {[liveParty.city, liveParty.phone].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                </div>

                {/* Single net balance only: ₹x DB / ₹x CR / ₹0 */}
                <div className="text-right shrink-0 whitespace-nowrap pt-0.5">
                  <div className={`text-base lg:text-lg font-black font-mono tabular-nums ${netToneCls}`}>
                    {pageData.netDisplay.text}
                  </div>
                </div>
              </div>

              {/* 2x2 Primary Actions Grid + Secondary Actions */}
              {(hasPrimaryGrid || hasSecondaryActions) && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  {hasPrimaryGrid && (
                    <div className="grid grid-cols-2 gap-2">
                      {canReceivePayment && (
                        <button
                          type="button"
                          onClick={() => setReceivePayOpen(true)}
                          className="min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer active:scale-[0.98]"
                        >
                          <Wallet className="w-3.5 h-3.5 shrink-0" />
                          <span>Receive payment</span>
                        </button>
                      )}

                      {canPaySupplier && (
                        <button
                          type="button"
                          disabled={supplierBalanceToPay <= 0.009}
                          onClick={() => setPaySupplierOpen(true)}
                          className="min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-amber-500 hover:bg-amber-600 text-white transition cursor-pointer active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          <span>₹ Pay supplier</span>
                        </button>
                      )}

                      {canNewSale && (
                        <button
                          type="button"
                          onClick={() => setNewSaleOpen(true)}
                          className="min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-purple-600 hover:bg-purple-700 text-white transition cursor-pointer active:scale-[0.98]"
                        >
                          <Plus className="w-3.5 h-3.5 shrink-0" />
                          <span>Sale</span>
                        </button>
                      )}

                      {canNewPurchase && (
                        <button
                          type="button"
                          onClick={() => setNewPurchaseOpen(true)}
                          className="min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-sky-600 hover:bg-sky-700 text-white transition cursor-pointer active:scale-[0.98]"
                        >
                          <Plus className="w-3.5 h-3.5 shrink-0" />
                          <span>Purchase</span>
                        </button>
                      )}
                    </div>
                  )}

                  {hasSecondaryActions && (
                    <div className="flex flex-wrap items-center gap-2">
                      {hasPhone && (
                        <a
                          href={`tel:${liveParty.phone.replace(/\s+/g, '')}`}
                          className="inline-flex flex-1 min-w-[70px] min-h-[38px] items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition active:scale-95 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/70"
                        >
                          <Phone className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300 shrink-0" />
                          <span>Call</span>
                        </a>
                      )}

                      {canEditAny && (
                        <button
                          type="button"
                          onClick={handleEditClick}
                          className="inline-flex flex-1 min-w-[70px] min-h-[38px] items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition active:scale-95 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/70 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300 shrink-0" />
                          <span>Edit</span>
                        </button>
                      )}

                      {showRemind && (
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex flex-1 min-w-[82px] min-h-[38px] items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition active:scale-95 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                        >
                          <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Remind</span>
                        </a>
                      )}

                      {showPayDriver && (
                        <button
                          type="button"
                          onClick={() => setPayDriverOpen(true)}
                          className="inline-flex flex-1 min-w-[96px] min-h-[38px] items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition active:scale-95 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/50 cursor-pointer"
                        >
                          <Wallet className="w-3.5 h-3.5 shrink-0" />
                          <span>Pay driver</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 3 Compact Stat Tiles: SOLD, BOUGHT, BILLS */}
              <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-center">
                <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl px-1.5 py-2 border border-slate-100 dark:border-slate-800 min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-400">
                    Sold
                  </div>
                  <div className="text-xs lg:text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums mt-0.5 truncate">
                    {formatIndianMoney(pageData.stats.sold, true)}
                  </div>
                </div>
                <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl px-1.5 py-2 border border-slate-100 dark:border-slate-800 min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-400">
                    Bought
                  </div>
                  <div className="text-xs lg:text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums mt-0.5 truncate">
                    {formatIndianMoney(pageData.stats.bought, true)}
                  </div>
                </div>
                <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl px-1.5 py-2 border border-slate-100 dark:border-slate-800 min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-400">
                    Bills
                  </div>
                  <div className="text-xs lg:text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums mt-0.5">
                    {pageData.stats.bills}
                  </div>
                </div>
              </div>
            </div>

            {liveParty.customerAccount && <CustomerAppCard account={liveParty.customerAccount} />}
          </div>

          {/* RIGHT COLUMN: One Combined Chronological Ledger (exact Customer Ledger layout) */}
          <div className="space-y-3 min-w-0">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
              <table className="w-full table-fixed text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pl-2 sm:pl-3 pr-1 w-[16%]">Date</th>
                    <th className="py-2.5 px-1">Detail</th>
                    <th className="py-2.5 px-0.5 text-right w-[17%]">Bill</th>
                    <th className="py-2.5 px-0.5 text-right w-[17%]">Paid</th>
                    <th
                      className={`py-2.5 pl-1 ${
                        canManagePayments ? 'pr-1 w-[18%]' : 'pr-3 w-[20%]'
                      } text-right`}
                    >
                      Bal
                    </th>
                    {canManagePayments && (
                      <th className="py-2.5 pr-1.5 w-[26px]" aria-label="Actions" />
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px] sm:text-xs">
                  {pageData.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canManagePayments ? 6 : 5}
                        className="py-8 text-center text-slate-400 dark:text-slate-500 text-xs"
                      >
                        No active transactions for this party.
                      </td>
                    </tr>
                  ) : (
                    pageData.rows.map((row) => {
                      const clickable = row.clickTarget !== null;
                      const absBal = Math.abs(row.runningNet);

                      // Payment edit/delete eligibility & lock checks (identical to CustomerAccountPage)
                      const kRow = row.customerKhataRow;
                      const groupParts = kRow ? groupFromRow(kRow) : null;
                      const isCustPaymentEntry = Boolean(
                        kRow &&
                          (Boolean(groupParts) ||
                            (kRow.kind === 'payment' && Boolean(kRow.sale) && Boolean(kRow.paymentEntry)) ||
                            ((kRow.kind === 'advance' || (kRow.kind === 'payment' && !kRow.sale)) &&
                              Boolean(kRow.advance)))
                      );

                      const checkGroupLock = () => {
                        if (!groupParts) return null;
                        const checks = [
                          ...groupParts.salePayments.map((gp) =>
                            canChangeEntry(
                              {
                                createdByUid: gp.payment.recordedBy || gp.sale.createdBy,
                                createdByName: gp.payment.recordedByName || gp.sale.createdByName,
                                createdAt: gp.payment.recordedAt || gp.payment.date || gp.sale.createdAt,
                              },
                              realUserUid,
                              permissions,
                              role
                            )
                          ),
                          ...groupParts.advances.map((adv) =>
                            canChangeEntry(
                              {
                                createdByUid: adv.createdBy,
                                createdByName: adv.createdByName,
                                createdAt: adv.createdAt || adv.date,
                              },
                              realUserUid,
                              permissions,
                              role
                            )
                          ),
                        ];
                        return checks.find((c) => !c.allowed) || checks[0] || null;
                      };

                      const changeCheck =
                        canManageCustPayments && isCustPaymentEntry && kRow
                          ? groupParts
                            ? checkGroupLock()
                            : kRow.kind === 'payment' && kRow.sale && kRow.paymentEntry
                            ? canChangeEntry(
                                {
                                  createdByUid: kRow.paymentEntry.recordedBy || kRow.sale.createdBy,
                                  createdByName:
                                    kRow.paymentEntry.recordedByName || kRow.sale.createdByName,
                                  createdAt:
                                    kRow.paymentEntry.recordedAt ||
                                    kRow.paymentEntry.date ||
                                    kRow.sale.createdAt,
                                },
                                realUserUid,
                                permissions,
                                role
                              )
                            : kRow.advance
                            ? canChangeEntry(
                                {
                                  createdByUid: kRow.advance.createdBy,
                                  createdByName: kRow.advance.createdByName,
                                  createdAt: kRow.advance.createdAt || kRow.advance.date,
                                },
                                realUserUid,
                                permissions,
                                role
                              )
                            : null
                          : null;

                      const isEditableCustPay = Boolean(
                        canManageCustPayments && isCustPaymentEntry && changeCheck?.allowed
                      );
                      const isEditableSupPay = Boolean(
                        canManageSupPayments &&
                          row.purchasePayment &&
                          row.purchasePayment.purchase.status !== 'cancelled'
                      );
                      const isEditableRow = isEditableCustPay || isEditableSupPay;

                      return (
                        <tr
                          key={row.id}
                          onClick={clickable ? () => handleOpenLedgerRow(row.clickTarget) : undefined}
                          onKeyDown={
                            clickable
                              ? (e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    handleOpenLedgerRow(row.clickTarget);
                                  }
                                }
                              : undefined
                          }
                          tabIndex={clickable ? 0 : undefined}
                          role={clickable ? 'button' : undefined}
                          className={
                            clickable
                              ? 'hover:bg-indigo-50/50 dark:hover:bg-slate-800/60 active:bg-indigo-50 dark:active:bg-slate-800 cursor-pointer transition'
                              : ''
                          }
                        >
                          <td className="py-2.5 pl-2 sm:pl-3 pr-1 align-top text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {row.isOpening ? 'Start' : fmtLedgerDateDDMMYY(row.date)}
                          </td>

                          <td className="py-2.5 px-1 align-top min-w-0">
                            <div
                              className={`font-semibold leading-snug break-words line-clamp-3 ${
                                row.rowKind === 'customer_advance'
                                  ? 'text-emerald-800 dark:text-emerald-300'
                                  : clickable
                                  ? 'text-slate-900 dark:text-slate-100'
                                  : 'text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {row.detail}
                            </div>
                            {changeCheck && !changeCheck.allowed && (
                              <div className="text-[10px] text-slate-400 leading-tight mt-0.5 break-words">
                                {formatLockReason(changeCheck.reason)}
                              </div>
                            )}
                            {changeCheck &&
                              changeCheck.allowed &&
                              role !== 'admin' &&
                              changeCheck.timeLeftLabel && (
                                <div className="text-[10px] text-slate-400 leading-tight mt-0.5">
                                  Can change for {changeCheck.timeLeftLabel} more
                                </div>
                              )}
                          </td>

                          <td className="py-2.5 px-0.5 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs text-rose-600 dark:text-rose-400 font-semibold whitespace-nowrap">
                            {row.billAmount > 0.009
                              ? formatIndianMoney(row.billAmount, false)
                              : '—'}
                          </td>

                          <td className="py-2.5 px-0.5 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-semibold whitespace-nowrap">
                            {row.paidAmount > 0.009 ? (
                              <span
                                className={
                                  row.paidTone === 'amber'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }
                              >
                                {formatIndianMoney(row.paidAmount, false)}
                              </span>
                            ) : (
                              <span className="text-emerald-600 dark:text-emerald-400">—</span>
                            )}
                          </td>

                          <td
                            className={`py-2.5 pl-1 ${
                              canManagePayments ? 'pr-1' : 'pr-3'
                            } text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-bold whitespace-nowrap text-slate-900 dark:text-slate-100`}
                          >
                            {absBal <= 0.009 ? (
                              '0'
                            ) : (
                              <>
                                {formatIndianMoney(absBal, false)}
                                <span className="block text-[9px] font-semibold uppercase tracking-wide leading-none mt-0.5 text-slate-500 dark:text-slate-400">
                                  {row.runningNet > 0 ? 'DB' : 'CR'}
                                </span>
                              </>
                            )}
                          </td>

                          {canManagePayments && (
                            <td className="py-1.5 pr-1 align-top text-right">
                              {isEditableRow ? (
                                <button
                                  type="button"
                                  onClick={(e) => openMenuForRow(e, row)}
                                  aria-label="Payment actions"
                                  className="w-6 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:bg-slate-200 transition cursor-pointer"
                                >
                                  <MoreVertical className="w-3.5 h-3.5" />
                                </button>
                              ) : null}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {shareError && <ErrorBox message={shareError} />}

            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => {
                  setShareError(null);
                  setStatementOpen(true);
                }}
                disabled={sharingPdf || pageData.rows.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800/80 transition cursor-pointer active:scale-95 disabled:opacity-50"
              >
                <FileText className="w-4 h-4 shrink-0" />
                <span>{sharingPdf ? 'Creating PDF…' : 'Share statement'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share statement sheet */}
      <ShareStatementSheet
        open={statementOpen}
        onClose={() => setStatementOpen(false)}
        tone="indigo"
        entryDates={preparedCombined.entryDates}
        busy={sharingPdf}
        onShare={handleShareStatement}
      />

      {/* Pay Supplier Full-Screen Flow */}
      {paySupplierOpen && liveParty.supplierSummary && (
        <MakePaymentsPage
          suppliers={supplierList}
          purchases={purchases}
          initialKey={liveParty.supplierSummary.key}
          onBack={() => setPaySupplierOpen(false)}
          onSaved={(n, tot) =>
            showActionToast(
              'Payments saved',
              `${n} ${n === 1 ? 'supplier' : 'suppliers'} · ${formatINR(tot, false)}`,
              'success'
            )
          }
        />
      )}

      {/* Pay Driver Sheet */}
      {payDriverOpen && driverPaySummary && (
        <PayDriverSheet
          driver={driverPaySummary}
          currentMonth={istCurrentMonth()}
          actor={{ uid: realUserUid, name: realUserName || 'Owner' }}
          onClose={() => setPayDriverOpen(false)}
          onPaid={(amount) =>
            showActionToast('Driver paid', `${liveParty.name} · ${fmtRupees(amount)}`, 'success')
          }
        />
      )}

      {/* One edit sheet when the party is both Customer and Supplier */}
      {editBothOpen && liveParty.customerAccount && liveParty.supplierSummary && (
        <EditBothSheet
          customer={liveParty.customerAccount}
          supplier={liveParty.supplierSummary}
          otherCustomerPhones={customerAccounts
            .filter((c) => c.key !== liveParty.customerAccount!.key && c.phone)
            .map((c) => ({ name: c.name, phone: c.phone }))}
          onClose={() => setEditBothOpen(false)}
          onSaved={() => showActionToast('Saved', liveParty.name, 'success')}
        />
      )}

      {/* Edit Customer Sheet */}
      {editCustomerOpen && liveParty.customerAccount && (
        <EditCustomerSheet
          account={liveParty.customerAccount}
          excludeLinkId={liveParty.linkId}
          otherCustomerNames={customerAccounts
            .filter((c) => c.key !== liveParty.customerAccount!.key)
            .map((c) => c.name)}
          otherCustomerPhones={customerAccounts
            .filter((c) => c.key !== liveParty.customerAccount!.key && c.phone)
            .map((c) => ({ name: c.name, phone: c.phone }))}
          onClose={() => setEditCustomerOpen(false)}
          onSave={async (details, openingDue) => {
            const cust = liveParty.customerAccount!;
            await updateCustomerDetails(
              cust.sales.map((s) => s.id),
              cust.advances.map((a) => a.id),
              details,
              cust.savedCustomerId,
              openingDue
            );
            showActionToast('Customer updated', details.name.trim(), 'success');
            void getCustomerKey(details);
          }}
        />
      )}

      {/* Edit Supplier Sheet */}
      {editSupplierOpen && liveParty.supplierSummary && (
        <EditSupplierSheet
          supplier={liveParty.supplierSummary}
          onClose={() => setEditSupplierOpen(false)}
          onSaved={() =>
            showActionToast('Supplier saved', liveParty.supplierSummary!.name, 'success')
          }
        />
      )}

      {/* Sale Detail Modal */}
      {detailSale && (
        <SaleDetailPage
          sale={detailSale}
          returns={salesReturns.filter((r) => r.saleId === detailSale.id)}
          billNo={saleBillNo(detailSale)}
          billDay={saleBillDay(detailSale)}
          showProfit={permissions.canViewFinances}
          customerDue={liveParty.customerAccount ? liveParty.customerAccount.balanceDue : null}
          onReceive={
            permissions.canRecordPayments &&
            detailSale.status !== 'cancelled' &&
            moneyPosition(detailSale).balance > 0 &&
            liveParty.customerAccount
              ? () => {
                  setDetailSaleId(null);
                  setReceivePayOpen(true);
                }
              : undefined
          }
          pdf={
            <PdfButtons
              iconOnly
              build={() => saleInvoicePdf(detailSale)}
              fileName={saleInvoiceFileName(detailSale)}
              title={saleInvoiceTitle(detailSale)}
              onError={(m) => showActionToast('PDF failed', m, 'error')}
            />
          }
          menuItems={[]}
          menuNote=""
          onClose={() => setDetailSaleId(null)}
        />
      )}

      {/* Sales Return Detail Sheet */}
      {detailSaleReturn && (
        <SalesReturnDetailSheet
          r={detailSaleReturn}
          sale={
            detailSaleReturn.saleId
              ? sales.find((s) => s.id === detailSaleReturn.saleId)
              : undefined
          }
          onClose={() => setDetailSaleReturn(null)}
          onOpenParentSale={(saleId) => {
            setDetailSaleReturn(null);
            setDetailSaleId(saleId);
          }}
          onError={(m) => showActionToast('PDF failed', m, 'error')}
        />
      )}

      {/* Purchase Detail Modal */}
      {detailPurchase && (
        <PurchaseDetailPage
          po={detailPurchase}
          returns={purchaseReturns.filter((r) => r.purchaseId === detailPurchase.id)}
          showPrices={Boolean(visibility.canSeeSupplierAmounts)}
          supplierDue={liveParty.supplierSummary?.balanceToPay ?? null}
          pdf={
            <PdfButtons
              iconOnly
              build={() =>
                purchaseOrderPdf(detailPurchase, Boolean(visibility.canSeeSupplierAmounts))
              }
              fileName={purchaseFileName(detailPurchase)}
              title={purchaseTitle(detailPurchase)}
              onError={(m) => showActionToast('PDF failed', m, 'error')}
            />
          }
          menuItems={[]}
          onPay={
            visibility.canSeeSupplierAmounts &&
            permissions.canRecordPurchasePayments &&
            detailPurchase.status !== 'cancelled' &&
            moneyPosition(detailPurchase).balance > 0.009 &&
            liveParty.supplierSummary
              ? () => {
                  setDetailPurchaseId(null);
                  setPaySupplierOpen(true);
                }
              : undefined
          }
          onClose={() => setDetailPurchaseId(null)}
        />
      )}

      {/* Purchase Return Detail Sheet */}
      {detailPurchaseReturn && (
        <PurchaseReturnDetailSheet
          r={detailPurchaseReturn}
          po={purchases.find((p) => p.id === detailPurchaseReturn.purchaseId)}
          showPrices={Boolean(visibility.canSeeSupplierAmounts)}
          onClose={() => setDetailPurchaseReturn(null)}
          onOpenParentPo={(poId) => {
            setDetailPurchaseReturn(null);
            setDetailPurchaseId(poId);
          }}
          onError={(m) => showActionToast('PDF failed', m, 'error')}
        />
      )}

      {/* Ride Detail Sheet */}
      {detailRide && (
        <RideDetailSheet ride={detailRide} onClose={() => setDetailRide(null)} />
      )}

      {/* Floating ⋮ Payment Action Popover */}
      {menuState && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setMenuState(null)}
            aria-hidden="true"
          />
          <div
            style={{ top: menuState.top, right: menuState.right }}
            className="fixed z-50 w-36 bg-white dark:bg-slate-900 rounded-xl shadow-xl border border-slate-200 dark:border-slate-700 py-1 overflow-hidden"
          >
            {menuState.canEdit && (
              <button
                type="button"
                onClick={() => {
                  const { custTarget, custGroup, supTarget } = menuState;
                  setMenuState(null);
                  if (custGroup) setEditingCustGroup(custGroup);
                  else if (custTarget) setEditingCustTarget(custTarget);
                  else if (supTarget) setEditingSupPayment(supTarget);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 active:bg-slate-100 flex items-center gap-2 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Edit</span>
              </button>
            )}
            {menuState.canRemove && (
              <button
                type="button"
                onClick={() => {
                  const { custTarget, custGroup, supTarget } = menuState;
                  setMenuState(null);
                  if (custGroup) setRemovingCustGroup(custGroup);
                  else if (custTarget) setRemovingCustTarget(custTarget);
                  else if (supTarget) setRemovingSupPayment(supTarget);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 active:bg-rose-100 flex items-center gap-2 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* Edit Customer Payment Group */}
      {editingCustGroup && liveParty.customerAccount && (() => {
        const account = liveParty.customerAccount;
        const linkedCash = findCashEntryForGroup(
          editingCustGroup.salePayments,
          editingCustGroup.advances
        );
        const gids = [
          ...editingCustGroup.salePayments.map((x) => x.payment.groupId),
          ...editingCustGroup.advances.map((a) => a.groupId),
        ].filter(Boolean) as string[];
        const existingGid = gids.length > 0 && gids.every((x) => x === gids[0]) ? gids[0] : undefined;
        return (
          <EditPaymentGroupSheet
            group={editingCustGroup}
            customerName={account.name}
            salesReturns={salesReturns}
            cashAccounts={cashAccounts}
            linkedCashEntry={linkedCash}
            onClose={() => setEditingCustGroup(null)}
            onSave={async (input) => {
              const candidateSaleIds = account.sales
                .filter((s) => s.status !== 'cancelled')
                .map((s) => s.id);
              const res = await editCustomerPaymentGroup({
                oldSalePayments: editingCustGroup.salePayments.map((x) => ({
                  saleId: x.sale.id,
                  paymentId: x.payment.id,
                })),
                oldAdvanceIds: editingCustGroup.advances.map((a) => a.id),
                customer: {
                  key: account.key,
                  name: account.name,
                  phone: account.phone || undefined,
                  savedCustomerId: account.savedCustomerId,
                },
                candidateSaleIds,
                amount: input.amount,
                date: input.date,
                mode: input.mode,
                note: input.note,
                groupId: existingGid,
              });
              await syncCustCashBank(res.groupId || existingGid, {
                date: input.date,
                amountDelta: round2(res.nextTotal - res.oldTotal),
                accountId: input.accountId,
                entryId: linkedCash?.id,
              });
              showActionToast('Payment updated', account.name, 'success');
            }}
          />
        );
      })()}

      {/* Remove Customer Payment Group */}
      {removingCustGroup && liveParty.customerAccount && (() => {
        const account = liveParty.customerAccount;
        const linkedCash = findCashEntryForGroup(
          removingCustGroup.salePayments,
          removingCustGroup.advances
        );
        return (
          <RemovePaymentGroupSheet
            group={removingCustGroup}
            currentPartyDue={account.balanceDue}
            onClose={() => setRemovingCustGroup(null)}
            onConfirm={async () => {
              for (const part of removingCustGroup.salePayments) {
                await deleteSalePayment(part.sale.id, part.payment.id);
              }
              for (const adv of removingCustGroup.advances) {
                await deleteCustomerAdvance(adv.id);
              }
              const totalAmt = round2(
                removingCustGroup.salePayments.reduce((a, x) => a + (x.payment.amount || 0), 0) +
                  removingCustGroup.advances.reduce((a, x) => a + (x.amount || 0), 0)
              );
              const gids = [
                ...removingCustGroup.salePayments.map((x) => x.payment.groupId),
                ...removingCustGroup.advances.map((a) => a.groupId),
              ].filter(Boolean) as string[];
              const gid = gids.length > 0 && gids.every((x) => x === gids[0]) ? gids[0] : undefined;
              await syncCustCashBank(gid, {
                amountDelta: -totalAmt,
                entryId: linkedCash?.id,
              });
              const hasOpen = removingCustGroup.advances.some((a) => a.forOpening);
              const hasRegAdv = removingCustGroup.advances.some((a) => !a.forOpening);
              const summaryLabel =
                [
                  hasOpen ? 'Opening balance' : '',
                  removingCustGroup.salePayments.map((p) => p.sale.invoiceNumber).join(', '),
                  hasRegAdv ? 'Advance' : '',
                ]
                  .filter(Boolean)
                  .join(' + ') || account.name;
              showActionToast('Payment removed', summaryLabel, 'success');
            }}
          />
        );
      })()}

      {/* Edit Single Customer Payment / Advance */}
      {editingCustTarget && liveParty.customerAccount && (() => {
        const account = liveParty.customerAccount;
        const linkedCash =
          editingCustTarget.kind === 'sale_payment'
            ? findCashEntryForGroup([
                { sale: editingCustTarget.sale, payment: editingCustTarget.payment },
              ])
            : findCashEntryForGroup([], [editingCustTarget.advance]);
        const canMultiAllocate =
          editingCustTarget.kind === 'sale_payment'
            ? Boolean(editingCustTarget.payment.groupId) ||
              Boolean(linkedCash) ||
              account.openingRemaining > 0.009 ||
              account.unpaidBillsCount > 1
            : Boolean(editingCustTarget.advance.forOpening) ||
              Boolean(editingCustTarget.advance.groupId) ||
              Boolean(linkedCash) ||
              account.openingRemaining > 0.009 ||
              account.unpaidBillsCount > 0;
        return (
          <EditPaymentEntrySheet
            target={editingCustTarget}
            salesReturns={salesReturns}
            cashAccounts={cashAccounts}
            linkedCashEntry={linkedCash}
            canMultiAllocate={canMultiAllocate}
            onClose={() => setEditingCustTarget(null)}
            onSave={async (input) => {
              if (canMultiAllocate) {
                const candidateSaleIds = account.sales
                  .filter((s) => s.status !== 'cancelled')
                  .map((s) => s.id);
                const oldGid =
                  editingCustTarget.kind === 'sale_payment'
                    ? editingCustTarget.payment.groupId
                    : editingCustTarget.advance.groupId;
                const res = await editCustomerPaymentGroup({
                  oldSalePayments:
                    editingCustTarget.kind === 'sale_payment'
                      ? [
                          {
                            saleId: editingCustTarget.sale.id,
                            paymentId: editingCustTarget.payment.id,
                          },
                        ]
                      : [],
                  oldAdvanceIds:
                    editingCustTarget.kind === 'advance' ? [editingCustTarget.advance.id] : [],
                  customer: {
                    key: account.key,
                    name: account.name,
                    phone: account.phone || undefined,
                    savedCustomerId: account.savedCustomerId,
                  },
                  candidateSaleIds,
                  amount: input.amount,
                  date: input.date,
                  mode: input.mode,
                  note: input.note,
                  groupId: oldGid,
                });
                await syncCustCashBank(res.groupId || oldGid, {
                  date: input.date,
                  amountDelta: round2(res.nextTotal - res.oldTotal),
                  accountId: input.accountId,
                  entryId: linkedCash?.id,
                });
                showActionToast('Payment updated', account.name, 'success');
              } else if (editingCustTarget.kind === 'sale_payment') {
                await editSalePayment(
                  editingCustTarget.sale.id,
                  editingCustTarget.payment.id,
                  input
                );
                await syncCustCashBank(editingCustTarget.payment.groupId, {
                  date: input.date,
                  amountDelta: round2(input.amount - editingCustTarget.payment.amount),
                  accountId: input.accountId,
                  entryId: linkedCash?.id,
                });
                showActionToast('Payment updated', `${editingCustTarget.sale.invoiceNumber}`, 'success');
              } else {
                await editCustomerAdvance(editingCustTarget.advance.id, input);
                await syncCustCashBank(editingCustTarget.advance.groupId, {
                  date: input.date,
                  amountDelta: round2(input.amount - editingCustTarget.advance.amount),
                  accountId: input.accountId,
                  entryId: linkedCash?.id,
                });
                showActionToast('Advance updated', `${account.name}`, 'success');
              }
            }}
          />
        );
      })()}

      {/* Remove Single Customer Payment / Advance */}
      {removingCustTarget && liveParty.customerAccount && (() => {
        const account = liveParty.customerAccount;
        const linkedCash =
          removingCustTarget.kind === 'sale_payment'
            ? findCashEntryForGroup([
                { sale: removingCustTarget.sale, payment: removingCustTarget.payment },
              ])
            : findCashEntryForGroup([], [removingCustTarget.advance]);
        return (
          <RemovePaymentConfirmSheet
            target={removingCustTarget}
            currentPartyDue={account.balanceDue}
            onClose={() => setRemovingCustTarget(null)}
            onConfirm={async () => {
              if (removingCustTarget.kind === 'sale_payment') {
                await deleteSalePayment(removingCustTarget.sale.id, removingCustTarget.payment.id);
                await syncCustCashBank(removingCustTarget.payment.groupId, {
                  amountDelta: -round2(removingCustTarget.payment.amount),
                  entryId: linkedCash?.id,
                });
                showActionToast('Payment removed', `${removingCustTarget.sale.invoiceNumber}`, 'success');
              } else {
                await deleteCustomerAdvance(removingCustTarget.advance.id);
                await syncCustCashBank(removingCustTarget.advance.groupId, {
                  amountDelta: -round2(removingCustTarget.advance.amount),
                  entryId: linkedCash?.id,
                });
                showActionToast(
                  removingCustTarget.advance.forOpening ? 'Payment removed' : 'Advance removed',
                  `${account.name}`,
                  'success'
                );
              }
            }}
          />
        );
      })()}

      {/* Edit Supplier Payment */}
      {editingSupPayment && (
        <EditSupplierPaymentSheet
          po={editingSupPayment.purchase}
          payment={editingSupPayment.payment}
          onClose={() => setEditingSupPayment(null)}
          onSave={async (input) => {
            const { purchase: po, payment: old } = editingSupPayment;
            await editPurchasePayment(po.id, old.id, { ...input, groupId: old.groupId });
            await syncSupCashBank(old.groupId, {
              date: input.date,
              amountDelta: round2(input.amount - old.amount),
            });
            showActionToast('Payment updated', po.poNumber, 'success');
          }}
        />
      )}

      {/* Remove Supplier Payment */}
      <ConfirmDialog
        open={Boolean(removingSupPayment)}
        title="Remove this payment?"
        message={
          removingSupPayment
            ? `${formatINR(removingSupPayment.payment.amount)} paid on ${fmtDate(
                removingSupPayment.payment.date
              )} will be removed from ${
                removingSupPayment.purchase.poNumber
              }, and its Cash & Bank entry too. The amount due goes back up.`
            : ''
        }
        confirmLabel="Remove"
        onCancel={() => setRemovingSupPayment(null)}
        onConfirm={async () => {
          const target = removingSupPayment;
          if (!target) return;
          await deletePurchasePayment(target.purchase.id, target.payment.id);
          await syncSupCashBank(target.payment.groupId, {
            amountDelta: -round2(target.payment.amount),
          });
          setRemovingSupPayment(null);
          showActionToast('Payment removed', target.purchase.poNumber, 'success');
        }}
      />
    </div>
  );
};
