import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Loader2, Package, Plus, Search, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useInventory } from '../../context/InventoryContext';
import { useTrade } from '../../context/TradeContext';
import { InventoryItem, SalesReturn, SalesReturnCondition } from '../../types/inventory';
import { getItemQuantity } from '../../utils/itemResolver';
import { formatINR, round2, todayISODate } from '../../utils/tradeMath';
import { CustomerAccount, customerNameKey, getCustomerKey } from './customerKhata';
import { ErrorBox } from './TradeUI';

export interface NewSalesReturnPageProps {
  editingReturn?: SalesReturn | null;
  customerAccounts: CustomerAccount[];
  onCancel: () => void;
  onSaved: (ret: SalesReturn) => void;
  backHandlerRef?: React.MutableRefObject<(() => void) | null>;
}

interface ReturnItemRow {
  id: string;
  itemId: string;
  quantity: string;
  rate: string;
}

const REASONS = [
  'Quality issue',
  'Damaged in transit',
  'Wrong item',
  'Customer rejected',
  'Other',
];

const fmtMoney = (n: number): string => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};

const makeRowId = () => `retrow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

export const NewSalesReturnPage: React.FC<NewSalesReturnPageProps> = ({
  editingReturn = null,
  customerAccounts,
  onCancel,
  onSaved,
  backHandlerRef,
}) => {
  const { permissions } = useAuth();
  const { items, showActionToast, clearActionToast } = useInventory();
  const {
    sales,
    customers: partySuggestions,
    createFreeSalesReturn,
    editSalesReturn,
  } = useTrade();

  const isEditMode = Boolean(editingReturn);

  // Customer state
  const [customerName, setCustomerName] = useState(() => editingReturn?.customerName || '');
  const [pickedCustomerKey, setPickedCustomerKey] = useState(() => editingReturn?.customerKey || '');
  const [pickedPhone, setPickedPhone] = useState(() => editingReturn?.customerPhone || '');
  const [pickedSavedId, setPickedSavedId] = useState(() => editingReturn?.savedCustomerId || '');
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
  const customerBoxRef = useRef<HTMLDivElement>(null);

  // Header metadata
  const [returnNo, setReturnNo] = useState(() => editingReturn?.returnNo || '');
  const [date, setDate] = useState(() => editingReturn?.date || todayISODate());

  // Items state
  const [rows, setRows] = useState<ReturnItemRow[]>(() =>
    editingReturn
      ? editingReturn.lines.map((l, idx) => ({
          id: `edit-${idx}-${l.itemId}`,
          itemId: l.itemId,
          quantity: String(l.quantity),
          rate: String(l.rate),
        }))
      : []
  );

  // Condition, Reason, Notes
  const [condition, setCondition] = useState<SalesReturnCondition>(
    () => editingReturn?.condition || 'good'
  );
  const [reason, setReason] = useState(() => editingReturn?.reason || REASONS[0]);
  const [notes, setNotes] = useState(() => editingReturn?.notes || '');

  // Product picker modal state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');

  // Submission / discard confirm state
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false);

  // Close customer dropdown on outside click
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (
        customerDropdownOpen &&
        customerBoxRef.current &&
        !customerBoxRef.current.contains(e.target as Node)
      ) {
        setCustomerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [customerDropdownOpen]);

  // Combined searchable customer options: CustomerAccounts + any remaining TradeContext party suggestions
  const customerChoices = useMemo(() => {
    const list: {
      key: string;
      savedCustomerId?: string;
      name: string;
      phone: string;
      address: string;
      city: string;
      balanceDue: number;
    }[] = customerAccounts.map((acc) => ({
      key: acc.key,
      savedCustomerId: acc.savedCustomerId,
      name: acc.name,
      phone: acc.phone || '',
      address: acc.address || acc.city || '',
      city: acc.city || '',
      balanceDue: acc.balanceDue,
    }));

    const seenNames = new Set(list.map((c) => c.name.trim().toLowerCase()));
    const seenPhones = new Set(
      list.map((c) => c.phone.replace(/\D/g, '').slice(-10)).filter((p) => p.length >= 7)
    );

    for (const p of partySuggestions) {
      const nKey = p.name.trim().toLowerCase();
      const phKey = (p.phone || '').replace(/\D/g, '').slice(-10);
      if (seenNames.has(nKey) || (phKey && seenPhones.has(phKey))) continue;
      list.push({
        key: getCustomerKey(p),
        name: p.name,
        phone: p.phone || '',
        address: p.address || '',
        city: p.address || '',
        balanceDue: 0,
      });
    }

    return list;
  }, [customerAccounts, partySuggestions]);

  const matchingCustomerChoices = useMemo(() => {
    const q = customerName.trim().toLowerCase();
    const filtered = q
      ? customerChoices.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            c.city.toLowerCase().includes(q) ||
            c.phone.toLowerCase().includes(q)
        )
      : customerChoices;
    return filtered.slice(0, 8);
  }, [customerChoices, customerName]);

  // Resolve matched CustomerAccount for the current selection
  const selectedAccount = useMemo<CustomerAccount | null>(() => {
    const trimmed = customerName.trim();
    if (!trimmed) return null;
    if (pickedSavedId) {
      const bySaved = customerAccounts.find((a) => a.savedCustomerId === pickedSavedId);
      if (bySaved && customerNameKey(bySaved.name) === customerNameKey(trimmed)) return bySaved;
    }
    if (pickedCustomerKey) {
      const byKey = customerAccounts.find((a) => a.key === pickedCustomerKey);
      if (byKey && customerNameKey(byKey.name) === customerNameKey(trimmed)) return byKey;
    }
    const nKey = customerNameKey(trimmed);
    const byName = customerAccounts.filter((a) => customerNameKey(a.name) === nKey);
    return byName.length === 1 ? byName[0] : null;
  }, [customerName, pickedCustomerKey, pickedSavedId, customerAccounts]);

  const effectiveCustomerKey = useMemo(() => {
    if (selectedAccount) return selectedAccount.key;
    if (pickedCustomerKey) return pickedCustomerKey;
    return getCustomerKey({ name: customerName, phone: pickedPhone });
  }, [selectedAccount, pickedCustomerKey, customerName, pickedPhone]);

  // Evaluate rows and total (qty × rate, no discount, no GST)
  const evaluatedRows = useMemo(() => {
    return rows.map((row) => {
      const item = items.find((i) => i.id === row.itemId) || null;
      const editFallback = editingReturn?.lines.find((l) => l.itemId === row.itemId);
      const itemName = item?.name || editFallback?.itemName || 'Item';
      const stock = item ? getItemQuantity(item) : 0;
      const qtyRaw = Number(row.quantity);
      const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 0;
      const rateRaw = row.rate.trim() === '' ? 0 : Number(row.rate);
      const validRate = Number.isFinite(rateRaw) && rateRaw >= 0 ? rateRaw : 0;
      const amount = round2(qty * validRate);
      return {
        row,
        item,
        itemName,
        stock,
        qty,
        rate: validRate,
        amount,
      };
    });
  }, [rows, items, editingReturn]);

  const totalCredit = useMemo(
    () => round2(evaluatedRows.reduce((sum, r) => sum + r.amount, 0)),
    [evaluatedRows]
  );

  // Customer balance calculation
  const currentAccountBalance = selectedAccount ? selectedAccount.balanceDue : 0;
  const isEditingSameAccount = Boolean(
    editingReturn &&
      selectedAccount &&
      ((editingReturn.savedCustomerId &&
        selectedAccount.savedCustomerId === editingReturn.savedCustomerId) ||
        editingReturn.customerKey === selectedAccount.key ||
        customerNameKey(editingReturn.customerName) === customerNameKey(selectedAccount.name))
  );
  const oldBalance = isEditingSameAccount
    ? round2(currentAccountBalance + (editingReturn?.total || 0))
    : currentAccountBalance;
  const newBalance = round2(oldBalance - totalCredit);

  // Dirty detection for discard dialog
  const isDirty = useMemo(() => {
    if (editingReturn) {
      const origSig = editingReturn.lines
        .map((l) => `${l.itemId}:${l.quantity}:${l.rate}`)
        .join('|');
      const curSig = rows
        .map((r) => `${r.itemId}:${Number(r.quantity) || 0}:${Number(r.rate) || 0}`)
        .join('|');
      return (
        origSig !== curSig ||
        customerName.trim() !== (editingReturn.customerName || '').trim() ||
        returnNo.trim() !== (editingReturn.returnNo || '').trim() ||
        date !== (editingReturn.date || '') ||
        condition !== editingReturn.condition ||
        reason !== editingReturn.reason ||
        notes.trim() !== (editingReturn.notes || '').trim()
      );
    }
    return (
      rows.length > 0 ||
      customerName.trim() !== '' ||
      returnNo.trim() !== '' ||
      date !== todayISODate() ||
      condition !== 'good' ||
      reason !== REASONS[0] ||
      notes.trim() !== ''
    );
  }, [editingReturn, rows, customerName, returnNo, date, condition, reason, notes]);

  const handleRequestCancel = useCallback(() => {
    if (busy) return;
    if (isDirty) {
      setDiscardDialogOpen(true);
    } else {
      onCancel();
    }
  }, [busy, isDirty, onCancel]);

  useEffect(() => {
    if (backHandlerRef) {
      backHandlerRef.current = handleRequestCancel;
      return () => {
        backHandlerRef.current = null;
      };
    }
  }, [backHandlerRef, handleRequestCancel]);

  // Row mutations
  const updateRow = (rowId: string, patch: Partial<ReturnItemRow>) => {
    setRows((prev) => prev.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));
  };

  const removeRow = (rowId: string) => {
    setRows((prev) => prev.filter((r) => r.id !== rowId));
  };

  // Used item IDs (same item can't be added twice)
  const usedItemIds = useMemo(() => new Set(rows.map((r) => r.itemId).filter(Boolean)), [rows]);

  const pickerResults = useMemo(() => {
    const available = items.filter((it) => !usedItemIds.has(it.id));
    const sorted = [...available].sort((a, b) => {
      const fa = a.type === 'finished_good' ? 0 : 1;
      const fb = b.type === 'finished_good' ? 0 : 1;
      return fa - fb || a.name.localeCompare(b.name);
    });
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        (it.sku || '').toLowerCase().includes(q) ||
        (it.category || '').toLowerCase().includes(q)
    );
  }, [items, usedItemIds, pickerSearch]);

  // Find default rate: customer's most recent loaded sale rate for this item, else item's sellingPrice
  const defaultRateForItem = useCallback(
    (it: InventoryItem): string => {
      const custTrimmed = customerName.trim();
      if (custTrimmed) {
        const targetSales = selectedAccount
          ? selectedAccount.sales.filter((s) => s.status !== 'cancelled')
          : sales.filter((s) => {
              if (s.status === 'cancelled') return false;
              const sKey = getCustomerKey(s.customer);
              return (
                (effectiveCustomerKey && sKey === effectiveCustomerKey) ||
                customerNameKey(s.customer?.name) === customerNameKey(custTrimmed)
              );
            });

        // Order newest first using bill/createdAt
        const ordered = [...targetSales].sort((a, b) => {
          const ta = new Date(a.createdAt).getTime() || 0;
          const tb = new Date(b.createdAt).getTime() || 0;
          return tb - ta;
        });

        for (const s of ordered) {
          const match = s.lines.find((l) => l.itemId === it.id);
          if (match && typeof match.rate === 'number' && Number.isFinite(match.rate)) {
            return String(match.rate);
          }
        }
      }
      return it.sellingPrice && it.sellingPrice > 0 ? String(it.sellingPrice) : '';
    },
    [customerName, selectedAccount, sales, effectiveCustomerKey]
  );

  const handlePickProduct = (it: InventoryItem) => {
    const newId = makeRowId();
    setRows((prev) => [
      ...prev,
      {
        id: newId,
        itemId: it.id,
        quantity: '1',
        rate: defaultRateForItem(it),
      },
    ]);
    setPickerOpen(false);
    setPickerSearch('');
    setSubmitError(null);
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (busy) return;
    setSubmitError(null);

    if (isEditMode && !permissions.canEditSalesReturn) {
      setSubmitError('Your user role does not have permission to edit sales returns.');
      return;
    }
    if (!isEditMode && !permissions.canCreateSalesReturn) {
      setSubmitError('Your user role does not have permission to record sales returns.');
      return;
    }

    const custTrimmed = customerName.trim();
    if (!custTrimmed) {
      setSubmitError('Customer is required.');
      return;
    }

    if (rows.length === 0) {
      setSubmitError('Add at least one item.');
      return;
    }

    const positiveRows = rows.filter((r) => {
      const n = Number(r.quantity);
      return Number.isFinite(n) && n > 0;
    });
    if (positiveRows.length === 0 || rows.some((r) => !(Number(r.quantity) > 0))) {
      setSubmitError('Enter a quantity greater than 0 for every item.');
      return;
    }

    for (const r of rows) {
      if (r.rate.trim() !== '') {
        const rateNum = Number(r.rate);
        if (!Number.isFinite(rateNum) || rateNum < 0) {
          setSubmitError("Rate can't be negative.");
          return;
        }
      }
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSubmitError('No internet connection — nothing was saved. Please try again.');
      return;
    }

    const payloadLines = rows.map((r) => {
      const rateNum = r.rate.trim() === '' ? 0 : round2(Number(r.rate));
      return {
        itemId: r.itemId,
        quantity: Number(r.quantity),
        rate: rateNum,
      };
    });

    const finalPhone = selectedAccount?.phone || pickedPhone || undefined;
    const finalSavedId = selectedAccount?.savedCustomerId || pickedSavedId || undefined;
    const finalKey = effectiveCustomerKey;

    setBusy(true);
    showActionToast(
      'Saving…',
      editingReturn ? `Updating ${editingReturn.returnNumber}` : `Sale return · ${custTrimmed}`,
      'saving'
    );

    try {
      if (editingReturn) {
        const updated = await editSalesReturn(editingReturn.id, {
          lines: payloadLines,
          reason,
          condition,
          date: date || todayISODate(),
          notes,
          returnNo: returnNo.trim(),
          customerName: custTrimmed,
          customerPhone: finalPhone || '',
          customerKey: finalKey,
          savedCustomerId: finalSavedId || '',
        });
        showActionToast(
          `Return ${updated.returnNo?.trim() ? `R ${updated.returnNo.trim()}` : updated.returnNumber} updated`,
          `Credit note ${fmtMoney(updated.total)}`,
          'success'
        );
        onSaved(updated);
      } else {
        const saved = await createFreeSalesReturn({
          customerName: custTrimmed,
          customerPhone: finalPhone,
          customerKey: finalKey,
          savedCustomerId: finalSavedId,
          returnNo: returnNo.trim(),
          lines: payloadLines,
          reason,
          condition,
          date: date || todayISODate(),
          notes,
        });
        showActionToast(
          `Return ${saved.returnNo?.trim() ? `R ${saved.returnNo.trim()}` : saved.returnNumber} saved`,
          `Credit note ${fmtMoney(saved.total)}`,
          'success'
        );
        onSaved(saved);
      }
    } catch (err: any) {
      clearActionToast();
      setSubmitError(err?.message || 'The return could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const editHeaderTitle = editingReturn
    ? editingReturn.returnNo?.trim()
      ? `Edit Return R ${editingReturn.returnNo.trim()}`
      : `Edit Return ${editingReturn.returnNumber}`
    : 'New Sale Return';

  const formatBalanceText = (val: number) =>
    val < -0.009 ? `Credit ${fmtMoney(-val)}` : fmtMoney(Math.max(0, val));

  return (
    <div className="max-w-3xl mx-auto pb-44">
      {/* Sticky Top Header */}
      <div
        style={{ top: 'calc(4rem + env(safe-area-inset-top))' }}
        className="sticky z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 mb-4 bg-slate-50/95 backdrop-blur-sm border-b border-slate-200 flex items-center justify-between gap-3"
      >
        <button
          type="button"
          onClick={handleRequestCancel}
          disabled={busy}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-50 shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Cancel</span>
        </button>
        <h1 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight truncate">
          {editHeaderTitle}
        </h1>
        <div className="w-16 shrink-0" aria-hidden />
      </div>

      <form id="new-sales-return-form" onSubmit={handleSave} className="space-y-4">
        {/* Card 1: Customer + Return no. + Date */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-2xs">
          <div className="relative" ref={customerBoxRef}>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              CUSTOMER *
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={customerName}
                onFocus={() => setCustomerDropdownOpen(true)}
                onChange={(e) => {
                  setCustomerName(e.target.value);
                  setPickedCustomerKey('');
                  setPickedPhone('');
                  setPickedSavedId('');
                  setCustomerDropdownOpen(true);
                  setSubmitError(null);
                }}
                placeholder="Search customer…"
                className="w-full pl-9 pr-8 py-2.5 text-sm rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 text-slate-900 font-medium transition"
              />
              {customerName && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomerName('');
                    setPickedCustomerKey('');
                    setPickedPhone('');
                    setPickedSavedId('');
                    setCustomerDropdownOpen(true);
                  }}
                  aria-label="Clear customer"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {selectedAccount && Math.abs(selectedAccount.balanceDue) > 0.009 && (
              <div
                className={`text-right text-xs font-bold mt-1 font-mono tabular-nums ${
                  selectedAccount.balanceDue > 0.009 ? 'text-rose-600' : 'text-emerald-700'
                }`}
              >
                {selectedAccount.balanceDue > 0.009
                  ? `Owes ${fmtMoney(selectedAccount.balanceDue)}`
                  : `Credit ${fmtMoney(-selectedAccount.balanceDue)}`}
              </div>
            )}

            {/* Customer Search Dropdown */}
            {customerDropdownOpen && matchingCustomerChoices.length > 0 && (
              <div className="absolute left-0 right-0 mt-1.5 bg-white rounded-2xl shadow-xl border border-slate-200 z-30 max-h-64 overflow-y-auto divide-y divide-slate-100">
                {matchingCustomerChoices.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => {
                      setCustomerName(c.name);
                      setPickedCustomerKey(c.key);
                      setPickedPhone(c.phone || '');
                      setPickedSavedId(c.savedCustomerId || '');
                      setCustomerDropdownOpen(false);
                      setSubmitError(null);
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-amber-50/70 flex items-center justify-between gap-2 cursor-pointer transition"
                  >
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                        {c.name}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {[c.city || c.address, c.phone].filter(Boolean).join(' · ') || 'Customer'}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      {c.balanceDue > 0.009 ? (
                        <span className="text-xs font-bold font-mono text-rose-600">
                          Due {fmtMoney(c.balanceDue)}
                        </span>
                      ) : c.balanceDue < -0.009 ? (
                        <span className="text-xs font-bold font-mono text-emerald-700">
                          Credit {fmtMoney(-c.balanceDue)}
                        </span>
                      ) : (
                        <span className="text-[11px] font-semibold text-emerald-700">₹0 due</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="min-w-0">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                RETURN NO.
              </label>
              <input
                type="text"
                value={returnNo}
                onChange={(e) => setReturnNo(e.target.value)}
                placeholder="e.g. 45"
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 text-slate-900"
              />
            </div>
            <div className="min-w-0">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                DATE
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Card 2: ITEMS (n) */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              ITEMS ({rows.length})
            </h2>
          </div>

          <table className="w-full table-fixed text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <th className="py-2 pl-3 pr-1">ITEM</th>
                <th className="py-2 px-1 text-right w-[56px] sm:w-[68px]">QTY</th>
                <th className="py-2 px-1 text-right w-[68px] sm:w-[82px]">RATE</th>
                <th className="py-2 px-1 text-right w-[68px] sm:w-[86px]">AMOUNT</th>
                <th className="py-2 pr-2 w-[30px]" aria-label="Remove" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {evaluatedRows.map((eRow) => {
                const { row, itemName, stock, amount } = eRow;
                return (
                  <tr key={row.id}>
                    <td className="py-2.5 pl-3 pr-1 align-top">
                      <div className="text-xs sm:text-sm font-semibold text-slate-900 leading-snug break-words">
                        {itemName}
                      </div>
                      <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5">
                        Stock {stock}
                      </div>
                    </td>

                    <td className="py-2 px-1 align-top text-right">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={row.quantity}
                        onChange={(e) => updateRow(row.id, { quantity: e.target.value })}
                        className={`w-full px-1.5 py-1.5 text-right text-xs font-semibold rounded-lg border tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                          !(Number(row.quantity) > 0)
                            ? 'border-amber-400 bg-amber-50 text-amber-900'
                            : 'border-slate-300 bg-white text-slate-900'
                        }`}
                      />
                    </td>

                    <td className="py-2 px-1 align-top text-right">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={row.rate}
                        placeholder="0"
                        onChange={(e) => updateRow(row.id, { rate: e.target.value })}
                        className={`w-full px-1.5 py-1.5 text-right text-xs font-semibold rounded-lg border tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                          row.rate.trim() !== '' && Number(row.rate) < 0
                            ? 'border-rose-400 bg-rose-50 text-rose-900'
                            : 'border-slate-300 bg-white text-slate-900'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-1 align-top text-right font-mono font-bold text-xs text-slate-900 tabular-nums truncate">
                      {amount > 0 ? fmtMoney(amount) : '₹0'}
                    </td>

                    <td className="py-2 pr-2 align-top text-right">
                      <button
                        type="button"
                        onClick={() => removeRow(row.id)}
                        aria-label="Remove item"
                        className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <button
            type="button"
            onClick={() => {
              setPickerSearch('');
              setPickerOpen(true);
            }}
            className="w-full py-3 px-3.5 border-t border-slate-200 bg-amber-50 hover:bg-amber-100 text-amber-700 font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add item</span>
          </button>
        </div>

        {/* Card 3: CONDITION + REASON + NOTES */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-2xs">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              CONDITION
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs font-bold">
              <button
                type="button"
                onClick={() => setCondition('good')}
                className={`px-3 py-2.5 rounded-xl border-2 cursor-pointer text-left transition ${
                  condition === 'good'
                    ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 text-slate-500 hover:bg-slate-50'
                }`}
              >
                Good – back to stock
              </button>
              <button
                type="button"
                onClick={() => setCondition('damaged')}
                className={`px-3 py-2.5 rounded-xl border-2 cursor-pointer text-left transition ${
                  condition === 'damaged'
                    ? 'border-rose-400 bg-rose-50 text-rose-800'
                    : 'border-slate-200 text-slate-500 hover:bg-slate-50'
                }`}
              >
                Damaged – don&apos;t add to stock
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="min-w-0">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                REASON
              </label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 text-slate-900"
              >
                {REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                NOTES
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 text-slate-900"
              />
            </div>
          </div>
        </div>

        <ErrorBox message={submitError} />
      </form>

      {/* Sticky Bottom Bar */}
      <div
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        className="fixed bottom-0 left-0 right-0 lg:left-64 z-30 bg-white/95 backdrop-blur-sm border-t border-slate-200 px-4 py-3 shadow-lg"
      >
        <div className="max-w-3xl mx-auto space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              CREDIT NOTE
            </span>
            <span className="text-lg sm:text-xl font-black font-mono tabular-nums text-slate-900">
              {fmtMoney(totalCredit)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 font-semibold">Customer owes</span>
            <span className="font-mono tabular-nums font-bold">
              <span className="text-slate-500">{formatBalanceText(oldBalance)}</span>
              <span className="text-slate-400 mx-1">→</span>
              <span className={newBalance < -0.009 ? 'text-emerald-700' : 'text-rose-600'}>
                {formatBalanceText(newBalance)}
              </span>
            </span>
          </div>

          <button
            type="submit"
            form="new-sales-return-form"
            disabled={busy}
            className="w-full py-3 px-4 rounded-xl text-sm font-bold text-white bg-amber-700 hover:bg-amber-800 transition shadow-sm cursor-pointer active:scale-99 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{busy ? 'Saving…' : 'Save return'}</span>
          </button>
        </div>
      </div>

      {/* Product Picker Modal (same layout as NewSalePage) */}
      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col max-h-[82vh] overflow-hidden"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
              <h3 className="text-sm font-bold text-slate-900 truncate">Choose product</h3>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Close product picker"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 border-b border-slate-100 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoFocus
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Search name or SKU…"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {pickerResults.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">No matching items found.</div>
              ) : (
                pickerResults.map((it) => {
                  const stock = getItemQuantity(it);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => handlePickProduct(it)}
                      className="w-full px-4 py-2.5 text-left flex items-center gap-3 hover:bg-amber-50/70 transition cursor-pointer"
                    >
                      {it.photoThumb ? (
                        <img
                          src={it.photoThumb}
                          alt={it.name}
                          className="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0 bg-white"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                          <Package className="w-4 h-4" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
                          {it.name}
                        </div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-2">
                          {it.sku && <span className="font-mono">{it.sku}</span>}
                          <span>
                            stock{' '}
                            <b className={stock <= 0 ? 'text-rose-600' : 'text-slate-700'}>
                              {stock} {it.unit}
                            </b>
                          </span>
                          {it.sellingPrice && it.sellingPrice > 0 ? (
                            <span className="font-mono text-slate-600">{fmtMoney(it.sellingPrice)}</span>
                          ) : null}
                        </div>
                      </div>

                      {usedItemIds.has(it.id) && (
                        <Check className="w-4 h-4 text-amber-600 shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Discard Confirmation Dialog */}
      {discardDialogOpen && (
        <div className="fixed inset-0 z-[60] bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl space-y-3">
            <h3 className="text-base font-bold text-slate-900">
              {isEditMode ? 'Discard changes?' : 'Discard this return?'}
            </h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              {isEditMode
                ? 'Your unsaved edits to this return will be lost.'
                : 'The details you entered on this return will be lost.'}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDiscardDialogOpen(false)}
                className="px-4 py-2 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl cursor-pointer hover:bg-slate-50"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setDiscardDialogOpen(false);
                  onCancel();
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
