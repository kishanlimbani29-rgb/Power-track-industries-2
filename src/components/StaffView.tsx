import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Link2,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  Search,
  FileText,
  Trash2,
  UserPlus,
  Wallet,
  X,
  Minus,
  Loader2,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import { mirrorPaymentsToCashBank, syncCashEntryFromPayment, useCashBank } from '../hooks/useCashBank';
import { useInventory, removeUndefinedFields } from '../context/InventoryContext';
import { useUnifiedParties } from '../hooks/useUnifiedParties';
import { useTrade } from '../context/TradeContext';
import { getCustomerKey } from './trade/customerKhata';
import { formatINR, todayISODate } from '../utils/tradeMath';
import { canChangeEntry, formatLockReason } from '../utils/changeWindow';
import {
  canCreatePartyRole,
  findCrossRoleNameConflict,
  findUnifiedPartyForAccount,
  getLinkableTargetRoles,
  PartyDirectoryAccount,
  PartyLink,
  PartyLinkMember,
  PartyRole,
  personNameKey,
} from './trade/partyDirectory';
import { DuplicateNameDot, LinkAccountSheet, LinkCreateAction, NameConflictBox } from './trade/LinkAccountSheet';
import { MergedPartyPage } from './trade/MergedPartyPage';
import { ShareStatementSheet } from './trade/ShareStatementSheet';
import { combinedStatementPdf, StatementDateRange } from '../utils/tradeDocuments';
import { shareOrDownloadPdf } from '../utils/tradePdf';
import { ErrorBox, Field, InfoBox, inputCls, PrimaryButton, Sheet } from './trade/TradeUI';
import { usePartyNavigation } from '../context/PartyNavigationContext';

// ---------------------------------------------------------------------------
// Types (Firestore: 'staff' and 'staff_entries')
// ---------------------------------------------------------------------------
export type StaffPayType = 'monthly' | 'daily' | 'piece';

export interface PieceRate {
  itemId: string;
  name: string;
  category?: string;
  rate: number;
}

export interface WorkLine {
  itemId: string;
  name: string;
  qty: number;
  rate: number;
  amount: number;
}
export type StaffMoneyMode = 'cash' | 'upi' | 'bank' | 'cheque';

export interface StaffMember {
  id: string;
  name: string;
  nameKey: string;
  phone?: string;
  work?: string;
  payType: StaffPayType;
  rate: number; // monthly salary or daily wage (0 for per piece)
  pieceRates?: PieceRate[]; // per piece workers
  joiningDate?: string;
  createdAt: string;
  createdBy?: string;
  createdByName?: string;
}

export interface StaffEntry {
  id: string;
  staffId: string;
  kind: 'salary' | 'advance' | 'payment' | 'work';
  date: string; // yyyy-mm-dd
  amount: number;
  // salary only
  month?: string; // yyyy-mm
  days?: number;
  otHours?: number;
  rate?: number;
  payType?: StaffPayType;
  // work (per piece) only
  lines?: WorkLine[];
  pieces?: number;
  // advance / payment only
  mode?: StaffMoneyMode;
  note?: string;
  createdAt: string;
  createdBy?: string;
  createdByName?: string;
  updatedAt?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MODES: { id: StaffMoneyMode; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: 'bank', label: 'Bank' },
  { id: 'cheque', label: 'Cheque' },
];

const nameKeyOf = (name?: string) => (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
const money = (n: number) => formatINR(Math.round(n), false);
const plain = (n: number) => Math.round(n).toLocaleString('en-IN');

const ddmmyy = (iso?: string) => {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getFullYear()
  ).slice(-2)}`;
};

const monthLabel = (ym?: string) => {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'short', year: 'numeric' });
};

const lastDayOfMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m, 0);
  return `${y}-${String(m).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const currentMonth = () => todayISODate().slice(0, 7);

const initials = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (w.length === 0) return '?';
  if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
  return (w[0][0] + w[1][0]).toUpperCase();
};

/** Monthly: per day = salary ÷ 26. Daily: per day = daily wage. OT per hour = per day ÷ 8. */
export function calcStaffSalary(payType: StaffPayType, rate: number, days: number, otHours: number) {
  const perDay = payType === 'monthly' ? rate / 26 : rate;
  const perHour = perDay / 8;
  const daysAmt = Math.round(perDay * days);
  const otAmt = Math.round(perHour * otHours);
  return { perDay, perHour, daysAmt, otAmt, total: daysAmt + otAmt };
}

const fmtNum = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const payTypeLabel = (p: StaffPayType) => (p === 'daily' ? 'Daily wage' : p === 'piece' ? 'Per piece' : 'Monthly');

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine;

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------
export const StaffView: React.FC = () => {
  const { permissions, role, realUserUid, realUserName } = useAuth();
  const { showActionToast, items } = useInventory();
  const p = permissions as any;
  const canView = Boolean(p.canViewStaffOption);
  const canManage = Boolean(p.canManageStaff);
  const canSeeSalary = Boolean(p.canViewStaffSalary);
  const canAddSalary = Boolean(p.canAddStaffSalary);
  const canAdvance = Boolean(p.canGiveStaffAdvance);
  const canPay = Boolean(p.canPayStaffSalary);
  const canEditEntries = Boolean(p.canEditStaffEntries);
  const canDeleteEntries = Boolean(p.canDeleteStaffEntries);
  const canManageCashBank = Boolean(p.canManageCashBank);

  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [entries, setEntries] = useState<StaffEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [staffForm, setStaffForm] = useState<{ edit?: StaffMember } | null>(null);

  const {
    parties: unifiedParties,
    allAccounts,
    duplicateAccountKeys,
    links: partyLinks,
    loaded: unifiedLoaded,
    linkAccounts,
  } = useUnifiedParties({ enabled: canView });

  const { pendingTarget, clearPendingTarget } = usePartyNavigation();
  useEffect(() => {
    if (!pendingTarget || pendingTarget.role !== 'staff') return;
    setSelectedId(pendingTarget.navKey);
    clearPendingTarget();
  }, [pendingTarget, clearPendingTarget]);

  const linkableTargetRoles = useMemo(
    () => getLinkableTargetRoles('staff', role, permissions),
    [role, permissions]
  );

  useEffect(() => {
    if (!canView) return;
    const unsub = onSnapshot(
      query(collection(db, 'staff'), orderBy('nameKey')),
      (snap) => {
        const list: StaffMember[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as StaffMember), id: d.id }));
        setStaff(list);
        setLoadError(null);
      },
      (e: any) => setLoadError(e?.message || 'Could not load staff.')
    );
    return () => unsub();
  }, [canView, role]);

  useEffect(() => {
    if (!canView || !canSeeSalary) {
      setEntries([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'staff_entries'), orderBy('date')),
      (snap) => {
        const list: StaffEntry[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as StaffEntry), id: d.id }));
        setEntries(list);
      },
      (e: any) => console.warn('Staff entries listener error:', e?.message || e)
    );
    return () => unsub();
  }, [canView, canSeeSalary, role]);

  const filtered = useMemo(() => {
    const q = nameKeyOf(search);
    if (!q) return staff;
    return staff.filter(
      (s) => nameKeyOf(s.name).includes(q) || (s.phone || '').includes(q) || nameKeyOf(s.work).includes(q)
    );
  }, [staff, search]);

  const selected = staff.find((s) => s.id === selectedId) || null;

  const products = useMemo(
    () =>
      [...(items || [])]
        .filter((i) => i.type !== 'raw_material' && i.type !== 'non_stock')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [items]
  );

  const saveStaff = async (data: Omit<StaffMember, 'id' | 'createdAt' | 'nameKey'>, edit?: StaffMember) => {
    if (!isOnline()) throw new Error('No internet connection — nothing was saved.');
    const name = data.name.trim().replace(/\s+/g, ' ');
    const nk = nameKeyOf(name);
    const nameChanged = !edit || personNameKey(edit.name) !== nk;
    if (nameChanged) {
      const editLinkId = edit
        ? findUnifiedPartyForAccount(unifiedParties, { role: 'staff', id: edit.id })?.linkId
        : undefined;
      const conflict = findCrossRoleNameConflict(name, allAccounts, {
        excludeRole: 'staff',
        excludeAccountId: edit?.id,
        excludeLinkId: editLinkId,
      });
      if (conflict) throw new Error(conflict.message);
      const localClash = staff.find((s) => s.nameKey === nk && s.id !== edit?.id);
      if (localClash) throw new Error('This name is already used by Staff. Use a different name.');
    }
    if (edit) {
      await updateDoc(doc(db, 'staff', edit.id), {
        name,
        nameKey: nk,
        phone: data.phone?.trim() ? data.phone.trim() : deleteField(),
        work: data.work?.trim() ? data.work.trim() : deleteField(),
        payType: data.payType,
        rate: data.rate,
        pieceRates: data.payType === 'piece' ? removeUndefinedFields(data.pieceRates || []) : deleteField(),
        joiningDate: data.joiningDate ? data.joiningDate : deleteField(),
        updatedAt: new Date().toISOString(),
      });
      showActionToast('Staff updated', name, 'success');
    } else {
      const ref = doc(collection(db, 'staff'));
      await setDoc(
        ref,
        removeUndefinedFields({
          id: ref.id,
          name,
          nameKey: nk,
          phone: data.phone?.trim() || undefined,
          work: data.work?.trim() || undefined,
          payType: data.payType,
          rate: data.rate,
          pieceRates: data.payType === 'piece' ? data.pieceRates || [] : undefined,
          joiningDate: data.joiningDate || undefined,
          createdAt: new Date().toISOString(),
          createdBy: realUserUid || undefined,
          createdByName: realUserName || undefined,
        })
      );
      showActionToast('Staff added', name, 'success');
    }
  };

  if (!canView) {
    return (
      <div className="max-w-3xl mx-auto bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
        Your role cannot see the Staff page.
      </div>
    );
  }

  // ---------------- Worker page / Merged party page ----------------
  if (selected) {
    const matchedStaffParty = findUnifiedPartyForAccount(unifiedParties, {
      role: 'staff',
      id: selected.id,
    });

    if (!unifiedLoaded) {
      return (
        <div className="max-w-3xl mx-auto py-16 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" />
        </div>
      );
    }

    if (matchedStaffParty && matchedStaffParty.roles.length >= 2) {
      return (
        <MergedPartyPage
          party={matchedStaffParty}
          primaryRole="staff"
          backLabel="Staff"
          onBack={() => setSelectedId(null)}
        />
      );
    }

    return (
      <>
        <WorkerPage
          member={selected}
          entries={entries.filter((e) => e.staffId === selected.id)}
          perms={{ canManage, canSeeSalary, canAddSalary, canAdvance, canPay, canEditEntries, canDeleteEntries, canManageCashBank }}
          changeCheck={(e) =>
            canChangeEntry(
              { createdByUid: e.createdBy, createdByName: e.createdByName, createdAt: e.createdAt } as any,
              realUserUid,
              permissions,
              role
            )
          }
          userUid={realUserUid}
          userName={realUserName}
          onBack={() => setSelectedId(null)}
          onEdit={() => setStaffForm({ edit: selected })}
          toast={showActionToast}
          products={products}
          linkableRoles={linkableTargetRoles}
          allAccounts={allAccounts}
          partyLinks={partyLinks}
          onLinkAccount={linkAccounts}
          onSaveRate={async (r) => {
            const list = [...(selected.pieceRates || []).filter((x) => x.itemId !== r.itemId), r];
            await updateDoc(doc(db, 'staff', selected.id), { pieceRates: removeUndefinedFields(list), updatedAt: new Date().toISOString() });
          }}
        />
        {staffForm && (
          <StaffFormSheet
            edit={staffForm.edit}
            showSalary={canSeeSalary}
            products={products}
            allAccounts={allAccounts}
            excludeLinkId={matchedStaffParty?.linkId}
            onClose={() => setStaffForm(null)}
            onSave={(d) => saveStaff(d, staffForm.edit)}
          />
        )}
      </>
    );
  }

  // ---------------- Staff list (names only) ----------------
  return (
    <div className="space-y-3 max-w-3xl mx-auto pb-24">
      {loadError && <ErrorBox message={loadError} />}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Staff name…"
            className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-900 placeholder:text-slate-400"
          />
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setStaffForm({})}
            className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer active:scale-95 transition"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add staff</span>
          </button>
        )}
      </div>

      <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider px-1">{staff.length} staff</div>

      {filtered.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          {staff.length === 0 ? 'No staff yet. Tap Add staff to add your first worker.' : 'No staff match your search.'}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden shadow-2xs">
          {filtered.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedId(s.id)}
              className="w-full text-left px-3.5 py-3 flex items-center gap-3 hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
            >
              <div className="w-10 h-10 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-xs flex items-center justify-center shrink-0">
                {initials(s.name)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">{s.name}</div>
                  {duplicateAccountKeys.has(`staff:${s.id}`) && <DuplicateNameDot />}
                </div>
                <div className="text-xs text-slate-500 truncate mt-0.5">
                  {[s.work, payTypeLabel(s.payType)].filter(Boolean).join(' · ')}
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          ))}
        </div>
      )}

      {staffForm && (
        <StaffFormSheet
          edit={staffForm.edit}
          showSalary={canSeeSalary || canManage}
          products={products}
          allAccounts={allAccounts}
          onClose={() => setStaffForm(null)}
          onSave={(d) => saveStaff(d, staffForm.edit)}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Worker page: name card + statement
// ---------------------------------------------------------------------------
type Perms = {
  canManage: boolean;
  canSeeSalary: boolean;
  canAddSalary: boolean;
  canAdvance: boolean;
  canPay: boolean;
  canEditEntries: boolean;
  canDeleteEntries: boolean;
  canManageCashBank: boolean;
};

const WorkerPage: React.FC<{
  member: StaffMember;
  entries: StaffEntry[];
  perms: Perms;
  changeCheck: (e: StaffEntry) => { allowed: boolean; reason?: string };
  userUid: string;
  userName: string;
  onBack: () => void;
  onEdit: () => void;
  toast: (title: string, message?: string, tone?: 'saving' | 'success' | 'error') => void;
  products: { id: string; name: string; category?: string }[];
  linkableRoles: PartyRole[];
  allAccounts: PartyDirectoryAccount[];
  partyLinks: PartyLink[];
  onLinkAccount: (a: PartyLinkMember, b: PartyLinkMember) => Promise<string>;
  onSaveRate: (r: PieceRate) => Promise<void>;
}> = ({
  member,
  entries,
  perms,
  changeCheck,
  userUid,
  userName,
  onBack,
  onEdit,
  toast,
  products,
  linkableRoles,
  allAccounts,
  partyLinks,
  onLinkAccount,
  onSaveRate,
}) => {
  const { role, permissions } = useAuth();
  const { createCustomer, saveSupplier } = useTrade();
  const [workPage, setWorkPage] = useState<{ edit?: StaffEntry } | null>(null);
  const [salarySheet, setSalarySheet] = useState<{ edit?: StaffEntry } | null>(null);
  const [moneySheet, setMoneySheet] = useState<{ kind: 'advance' | 'payment'; edit?: StaffEntry } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<StaffEntry | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);

  const rows = useMemo(() => {
    const sorted = [...entries].sort(
      (a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || '')
    );
    let bal = 0;
    return sorted.map((e) => {
      if (e.kind === 'salary' || e.kind === 'work') bal += e.amount || 0;
      else bal -= e.amount || 0;
      return { e, bal: Math.round(bal) };
    });
  }, [entries]);

  const isEarn = (e: StaffEntry) => e.kind === 'salary' || e.kind === 'work';
  const totalSalary = entries.filter(isEarn).reduce((a, e) => a + (e.amount || 0), 0);
  const totalPaid = entries.filter((e) => !isEarn(e)).reduce((a, e) => a + (e.amount || 0), 0);
  const toPay = Math.round(totalSalary - totalPaid);
  const hasPhone = (member.phone || '').replace(/\D/g, '').length >= 6;

  const saveEntry = async (data: Partial<StaffEntry>, edit?: StaffEntry): Promise<string> => {
    if (!isOnline()) throw new Error('No internet connection — nothing was saved.');
    if (edit) {
      const patch: Record<string, any> = { ...data, updatedAt: new Date().toISOString() };
      Object.keys(patch).forEach((k) => {
        if (patch[k] === undefined || patch[k] === '') patch[k] = deleteField();
        else if (Array.isArray(patch[k])) patch[k] = removeUndefinedFields(patch[k]);
      });
      await updateDoc(doc(db, 'staff_entries', edit.id), patch);
      return edit.id;
    } else {
      const ref = doc(collection(db, 'staff_entries'));
      await setDoc(
        ref,
        removeUndefinedFields({
          ...data,
          id: ref.id,
          staffId: member.id,
          createdAt: new Date().toISOString(),
          createdBy: userUid || undefined,
          createdByName: userName || undefined,
        })
      );
      return ref.id;
    }
  };

  const handleShareStatement = async (range: StatementDateRange) => {
    if (sharingPdf) return;
    setSharingPdf(true);
    try {
      const blob = combinedStatementPdf({
        partyName: member.name,
        staffEntries: entries,
        dateRange: range,
      });
      const safeName = member.name.replace(/\s+/g, '_') || 'Staff';
      await shareOrDownloadPdf(
        blob,
        `Statement_${safeName}.pdf`,
        `${member.name} — Statement`,
        'share'
      );
      setStatementOpen(false);
    } catch (e: any) {
      toast('Could not create PDF', e?.message || 'Please try again.', 'error');
    } finally {
      setSharingPdf(false);
    }
  };

  if (workPage) {
    return (
      <AddWorkPage
        member={member}
        edit={workPage.edit}
        currentToPay={toPay}
        showBalance={perms.canSeeSalary}
        products={products}
        canSaveRate={perms.canManage}
        onSaveRate={onSaveRate}
        onCancel={() => setWorkPage(null)}
        onSave={async (d) => {
          await saveEntry(d, workPage.edit);
          toast(workPage.edit ? 'Work updated' : 'Work added', member.name, 'success');
          setWorkPage(null);
        }}
      />
    );
  }

  return (
    <div className="space-y-3 max-w-3xl mx-auto pb-16">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-indigo-600 transition cursor-pointer py-1"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Staff</span>
      </button>

      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0">
            {initials(member.name)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-black text-slate-900 truncate">{member.name}</div>
            <div className="text-xs text-slate-500 truncate">
              {[
                member.work,
                member.payType === 'piece'
                  ? `Per piece · ${(member.pieceRates || []).length} products`
                  : perms.canSeeSalary
                  ? member.payType === 'daily'
                    ? `${money(member.rate)}/day`
                    : `${money(member.rate)}/month`
                  : member.payType === 'daily'
                  ? 'Daily wage'
                  : 'Monthly',
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
          {hasPhone && (
            <a
              href={`tel:${(member.phone || '').replace(/\s+/g, '')}`}
              aria-label="Call"
              className="w-9 h-9 rounded-xl border border-slate-300 bg-white text-slate-600 flex items-center justify-center hover:bg-slate-50 shrink-0"
            >
              <Phone className="w-4 h-4" />
            </a>
          )}
          {perms.canManage && (
            <button
              type="button"
              onClick={onEdit}
              aria-label="Edit staff"
              className="w-9 h-9 rounded-xl border border-slate-300 bg-white text-slate-600 flex items-center justify-center hover:bg-slate-50 shrink-0 cursor-pointer"
            >
              <Pencil className="w-4 h-4" />
            </button>
          )}
        </div>

        {perms.canAddSalary && (
          <button
            type="button"
            onClick={() => (member.payType === 'piece' ? setWorkPage({}) : setSalarySheet({}))}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer active:scale-95 transition"
          >
            <Plus className="w-4 h-4" />
            <span>{member.payType === 'piece' ? 'Add work' : 'Add salary'}</span>
          </button>
        )}
        {(perms.canAdvance || perms.canPay) && (
          <div className="flex gap-2">
            {perms.canAdvance && (
              <button
                type="button"
                onClick={() => setMoneySheet({ kind: 'advance' })}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white cursor-pointer active:scale-95 transition whitespace-nowrap"
              >
                <span>₹ Give advance</span>
              </button>
            )}
            {perms.canPay && (
              <button
                type="button"
                onClick={() => setMoneySheet({ kind: 'payment' })}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer active:scale-95 transition whitespace-nowrap"
              >
                <Wallet className="w-3.5 h-3.5 hidden sm:inline-block" />
                <span>{member.payType === 'piece' ? '₹ Pay' : '₹ Pay salary'}</span>
              </button>
            )}
          </div>
        )}
        {linkableRoles.length > 0 && (
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setLinkOpen(true)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer active:scale-95 transition"
            >
              <Link2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>Link to another account</span>
            </button>
          </div>
        )}
        {linkOpen && (() => {
          const staffCreateActions: LinkCreateAction[] = [];
          if (linkableRoles.includes('customer') && canCreatePartyRole('customer', role, permissions)) {
            staffCreateActions.push({
              role: 'customer',
              label: `Add ${member.name} as a customer`,
              onCreateAndLink: async () => {
                const cust = await createCustomer({ name: member.name, phone: member.phone });
                await onLinkAccount(
                  { role: 'staff', accountId: member.id, name: member.name },
                  {
                    role: 'customer',
                    accountId: cust.id,
                    altKey: getCustomerKey(cust),
                    name: cust.name,
                  }
                );
                toast('Customer added', member.name, 'success');
              },
            });
          }
          if (linkableRoles.includes('supplier') && canCreatePartyRole('supplier', role, permissions)) {
            staffCreateActions.push({
              role: 'supplier',
              label: `Add ${member.name} as a supplier`,
              onCreateAndLink: async () => {
                const sup = await saveSupplier({ details: { name: member.name, phone: member.phone } });
                if (!sup) throw new Error('Could not create supplier.');
                await onLinkAccount(
                  { role: 'staff', accountId: member.id, name: member.name },
                  {
                    role: 'supplier',
                    accountId: sup.id,
                    altKey: `saved:${sup.id}`,
                    name: sup.name,
                  }
                );
                toast('Supplier added', member.name, 'success');
              },
            });
          }
          return (
            <LinkAccountSheet
              title="Link to another account"
              source={{ role: 'staff', accountId: member.id, name: member.name }}
              allowedRoles={linkableRoles}
              allAccounts={allAccounts}
              links={partyLinks}
              tone="indigo"
              createActions={staffCreateActions}
              onClose={() => setLinkOpen(false)}
              onLink={async (target) => {
                await onLinkAccount({ role: 'staff', accountId: member.id, name: member.name }, target);
                toast('Accounts linked', `${member.name} · ${target.name}`, 'success');
              }}
            />
          );
        })()}

        {perms.canSeeSalary && (
          <div className="grid grid-cols-3 gap-2 pt-1">
            <div className="bg-slate-50 rounded-xl px-2.5 py-2 border border-slate-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{member.payType === 'piece' ? 'Earned' : 'Salary'}</div>
              <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-slate-900 truncate">{money(totalSalary)}</div>
            </div>
            <div className="bg-slate-50 rounded-xl px-2.5 py-2 border border-slate-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Paid</div>
              <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-emerald-700 truncate">{money(totalPaid)}</div>
            </div>
            <div className="bg-slate-50 rounded-xl px-2.5 py-2 border border-slate-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{toPay < 0 ? 'Advance' : 'To pay'}</div>
              <div className={`text-xs sm:text-sm font-bold font-mono tabular-nums truncate ${toPay < 0 ? 'text-amber-700' : 'text-indigo-700'}`}>
                {money(Math.abs(toPay))}
              </div>
            </div>
          </div>
        )}
      </div>

      {perms.canSeeSalary ? (
        <>
          <div className="bg-white rounded-2xl border border-slate-200 overflow-visible shadow-2xs">
            <div className="grid grid-cols-[44px_minmax(0,1fr)_46px_46px_54px_18px] gap-1 px-2 py-2.5 bg-slate-50 border-b border-slate-200 rounded-t-2xl text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <div>Date</div>
              <div>Detail</div>
              <div className="text-right">{member.payType === 'piece' ? 'Earned' : 'Salary'}</div>
              <div className="text-right">Paid</div>
              <div className="text-right">Bal</div>
              <div />
            </div>
            {rows.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">No entries yet.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {rows.map(({ e, bal }) => {
                  const check = changeCheck(e);
                  const canEditThis = perms.canEditEntries && check.allowed;
                  const canDeleteThis = perms.canDeleteEntries && check.allowed;
                  const showMenu = (perms.canEditEntries || perms.canDeleteEntries) && (canEditThis || canDeleteThis);
                  const isAdv = e.kind === 'advance';
                  const detail =
                    e.kind === 'work'
                      ? `Work · ${plain(e.pieces || 0)} pcs`
                      : e.kind === 'salary'
                      ? `Salary · ${monthLabel(e.month)}`
                      : `${isAdv ? 'Advance' : 'Salary paid'} · ${(e.mode || 'cash').toUpperCase()}`;
                  const sub =
                    e.kind === 'work'
                      ? (e.lines || []).map((l) => `${l.name} × ${plain(l.qty)}`).join(', ') + (e.note ? ` · ${e.note}` : '')
                      : e.kind === 'salary'
                      ? `${fmtNum(e.days || 0)} days${e.otHours ? ` + ${fmtNum(e.otHours)}h OT` : ''}`
                      : e.note || '';
                  return (
                    <div key={e.id} className="relative grid grid-cols-[44px_minmax(0,1fr)_46px_46px_54px_18px] gap-1 px-2 py-2.5 text-[11px] sm:text-xs">
                      <div className="text-slate-500 text-[9.5px] sm:text-xs whitespace-nowrap">{ddmmyy(e.date)}</div>
                      <div className="min-w-0">
                        <div className={`font-semibold leading-snug ${isAdv ? 'text-amber-700' : 'text-slate-800'}`}>{detail}</div>
                        {sub && <div className="text-[10px] text-slate-400 leading-tight mt-0.5 truncate">{sub}</div>}
                        {(perms.canEditEntries || perms.canDeleteEntries) && !check.allowed && (
                          <div className="text-[10px] text-slate-400 leading-tight mt-0.5">{formatLockReason(check.reason)}</div>
                        )}
                      </div>
                      <div className="text-right font-mono tabular-nums text-[10px] sm:text-xs text-slate-900">
                        {isEarn(e) ? plain(e.amount) : '—'}
                      </div>
                      <div className="text-right font-mono tabular-nums text-[10px] sm:text-xs text-emerald-700">
                        {isEarn(e) ? '—' : plain(e.amount)}
                      </div>
                      <div className={`text-right font-mono tabular-nums font-bold text-[10px] sm:text-xs ${bal < 0 ? 'text-amber-700' : 'text-indigo-700'}`}>
                        {bal < 0 ? (
                          <>
                            <span className="block text-[9px] font-semibold uppercase leading-none mb-0.5">Adv</span>
                            {plain(-bal)}
                          </>
                        ) : (
                          plain(bal)
                        )}
                      </div>
                      <div className="flex justify-end">
                        {showMenu && (
                          <button
                            type="button"
                            onClick={() => setMenuFor(menuFor === e.id ? null : e.id)}
                            aria-label="Entry actions"
                            className="w-6 h-7 -mt-1 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      {menuFor === e.id && (
                        <>
                          <div className="fixed inset-0 z-40" onClick={() => setMenuFor(null)} aria-hidden="true" />
                          <div className="absolute right-2 top-9 z-50 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1 overflow-hidden">
                            {canEditThis && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuFor(null);
                                  if (e.kind === 'work') setWorkPage({ edit: e });
                                  else if (e.kind === 'salary') setSalarySheet({ edit: e });
                                  else setMoneySheet({ kind: e.kind as 'advance' | 'payment', edit: e });
                                }}
                                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5 text-indigo-600" />
                                <span>Edit</span>
                              </button>
                            )}
                            {canDeleteThis && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuFor(null);
                                  setRemoveTarget(e);
                                }}
                                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Remove</span>
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {rows.length > 0 && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setStatementOpen(true)}
                disabled={sharingPdf}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition cursor-pointer active:scale-95 disabled:opacity-50"
              >
                <FileText className="w-4 h-4" />
                <span>{sharingPdf ? 'Creating PDF…' : 'Share statement'}</span>
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
          Salary details are hidden for your role.
        </div>
      )}

      {salarySheet && (
        <SalarySheet
          member={member}
          edit={salarySheet.edit}
          currentToPay={toPay}
          onClose={() => setSalarySheet(null)}
          onSave={async (d) => {
            await saveEntry(d, salarySheet.edit);
            toast(salarySheet.edit ? 'Salary updated' : 'Salary added', member.name, 'success');
          }}
        />
      )}
      {moneySheet && (
        <MoneySheet
          member={member}
          kind={moneySheet.kind}
          edit={moneySheet.edit}
          currentToPay={toPay}
          showBalance={perms.canSeeSalary}
          onClose={() => setMoneySheet(null)}
          onSave={async (d, cashAccountId) => {
            const editEntry = moneySheet.edit;
            const savedId = await saveEntry(d, editEntry);
            if (!editEntry && cashAccountId) {
              const msg = await mirrorPaymentsToCashBank({ uid: userUid, name: userName || 'User' }, [
                { accountId: cashAccountId, date: d.date || todayISODate(), kind: 'out', amount: d.amount || 0, title: member.name, note: moneySheet.kind === 'advance' ? 'Advance' : 'Salary paid', linkType: 'staff_payment', linkId: savedId },
              ]);
              if (msg) toast('Saved, but not added to Cash & Bank', msg, 'error');
            } else if (editEntry && perms.canManageCashBank) {
              const delta = Math.round(((d.amount || 0) - (editEntry.amount || 0)) * 100) / 100;
              const msg = await syncCashEntryFromPayment('staff_payment', editEntry.id, {
                date: d.date,
                amountDelta: delta,
              });
              if (msg) toast('Updated, but Cash & Bank was not updated', msg, 'error');
            }
            toast(
              editEntry ? 'Entry updated' : moneySheet.kind === 'advance' ? 'Advance saved' : 'Salary paid',
              member.name,
              'success'
            );
          }}
        />
      )}
      <ShareStatementSheet
        open={statementOpen}
        onClose={() => setStatementOpen(false)}
        tone="indigo"
        entryDates={entries.map((e) => e.date)}
        busy={sharingPdf}
        onShare={handleShareStatement}
      />

      {removeTarget && (
        <RemoveEntrySheet
          member={member}
          entry={removeTarget}
          currentToPay={toPay}
          onClose={() => setRemoveTarget(null)}
          onConfirm={async () => {
            if (!isOnline()) throw new Error('No internet connection — nothing was removed.');
            await deleteDoc(doc(db, 'staff_entries', removeTarget.id));
            if ((removeTarget.kind === 'payment' || removeTarget.kind === 'advance') && perms.canManageCashBank) {
              const msg = await syncCashEntryFromPayment('staff_payment', removeTarget.id, {
                amountDelta: -(removeTarget.amount || 0),
              });
              if (msg) toast('Removed, but Cash & Bank was not updated', msg, 'error');
            }
            toast('Entry removed', member.name, 'success');
          }}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Add work (per piece) — full page
// ---------------------------------------------------------------------------
type WorkRow = { itemId: string; name: string; category?: string; rate: number; qty: string; extra: boolean };

const AddWorkPage: React.FC<{
  member: StaffMember;
  edit?: StaffEntry;
  currentToPay: number;
  showBalance: boolean;
  products: { id: string; name: string; category?: string }[];
  canSaveRate: boolean;
  onSaveRate: (r: PieceRate) => Promise<void>;
  onCancel: () => void;
  onSave: (d: Partial<StaffEntry>) => Promise<void>;
}> = ({ member, edit, currentToPay, showBalance, products, canSaveRate, onSaveRate, onCancel, onSave }) => {
  const [date, setDate] = useState(edit?.date || todayISODate());
  const [note, setNote] = useState(edit?.note || '');
  const [rows, setRows] = useState<WorkRow[]>(() => {
    const base: WorkRow[] = (member.pieceRates || []).map((r) => ({
      itemId: r.itemId,
      name: r.name,
      category: r.category,
      rate: r.rate,
      qty: '',
      extra: false,
    }));
    for (const l of edit?.lines || []) {
      const i = base.findIndex((b) => b.itemId === l.itemId);
      if (i >= 0) base[i] = { ...base[i], rate: l.rate, qty: String(l.qty) };
      else base.push({ itemId: l.itemId, name: l.name, rate: l.rate, qty: String(l.qty), extra: true });
    }
    return base;
  });
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = rows
    .map((r) => {
      const q = Number(r.qty) || 0;
      return { itemId: r.itemId, name: r.name, qty: q, rate: r.rate, amount: Math.round(q * r.rate * 100) / 100 };
    })
    .filter((l) => l.qty > 0);
  const pieces = lines.reduce((a, l) => a + l.qty, 0);
  const total = Math.round(lines.reduce((a, l) => a + l.amount, 0));
  const nextToPay = Math.round(currentToPay - (edit?.amount || 0) + total);

  const setQty = (id: string, v: string) => {
    setError(null);
    setRows((list) => list.map((r) => (r.itemId === id ? { ...r, qty: v } : r)));
  };
  const step = (id: string, d: number) => {
    setRows((list) =>
      list.map((r) => (r.itemId === id ? { ...r, qty: String(Math.max(0, (Number(r.qty) || 0) + d)) } : r))
    );
  };

  const submit = async () => {
    if (lines.length === 0) return setError('Enter pieces made for at least one product.');
    if (lines.some((l) => !(l.rate > 0))) return setError('A product has no rate. Set its rate first.');
    setBusy(true);
    setError(null);
    try {
      await onSave({ kind: 'work', date: date || todayISODate(), lines, pieces, amount: total, note: note.trim() || undefined });
    } catch (e: any) {
      setError(e?.message || 'Could not save work.');
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto pb-32 space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-indigo-600 cursor-pointer py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Cancel</span>
        </button>
        <div className="flex-1 text-center font-black text-slate-900">{edit ? 'Edit work' : 'Add work'}</div>
        <div className="w-16" />
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex items-center gap-3 shadow-2xs">
        <div className="w-10 h-10 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-xs flex items-center justify-center shrink-0">
          {initials(member.name)}
        </div>
        <div className="min-w-0">
          <div className="text-sm font-black text-slate-900 truncate">{member.name}</div>
          <div className="text-xs text-slate-500">
            Per piece{showBalance ? ` · ${currentToPay < 0 ? 'Advance' : 'To pay'} ${money(Math.abs(currentToPay))}` : ''}
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex items-center justify-between gap-3 shadow-2xs">
        <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Date</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + ' max-w-[11rem]'} />
      </div>

      <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider px-1">Pieces made</div>
      {rows.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
          No products in this worker's rate list yet. Use Add another product.
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 shadow-2xs">
          {rows.map((r) => {
            const q = Number(r.qty) || 0;
            const amt = Math.round(q * r.rate);
            return (
              <div key={r.itemId} className="p-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-slate-900 truncate">{r.name}</div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {r.category ? `${r.category} · ` : ''}₹{fmtNum(r.rate)} / pc
                    </div>
                  </div>
                  <div className={`font-mono font-bold text-sm tabular-nums ${q > 0 ? 'text-slate-900' : 'text-slate-300'}`}>
                    {money(amt)}
                  </div>
                  {r.extra && (
                    <button
                      type="button"
                      aria-label="Remove product"
                      onClick={() => setRows((list) => list.filter((x) => x.itemId !== r.itemId))}
                      className="w-7 h-7 -mt-0.5 rounded-lg text-rose-600 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => step(r.itemId, -1)}
                    className="w-10 h-10 rounded-xl border border-slate-200 bg-white text-slate-700 flex items-center justify-center cursor-pointer active:scale-95"
                    aria-label="Less"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="any"
                    value={r.qty}
                    placeholder="0"
                    onChange={(e) => setQty(r.itemId, e.target.value)}
                    className={inputCls + ' flex-1 text-center text-base font-bold'}
                  />
                  <button
                    type="button"
                    onClick={() => step(r.itemId, 1)}
                    className="w-10 h-10 rounded-xl border border-slate-200 bg-white text-slate-700 flex items-center justify-center cursor-pointer active:scale-95"
                    aria-label="More"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                  <span className="text-xs text-slate-500 w-6">pcs</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-700 hover:text-indigo-800 cursor-pointer py-1"
        >
          <Plus className="w-4 h-4" />
          <span>Add another product</span>
        </button>
      </div>

      <Field label="Note">
        <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
      </Field>
      <ErrorBox message={error} />

      <div
        className="fixed left-0 right-0 bottom-0 z-30 bg-white border-t border-slate-200 shadow-[0_-6px_16px_rgba(0,0,0,0.06)]"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center gap-3">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{plain(pieces)} pcs · Total</div>
            <div className="text-xl font-black font-mono tabular-nums text-indigo-700">{money(total)}</div>
            {showBalance && (
              <div className="text-[10px] text-slate-400">
                {nextToPay < 0 ? 'Advance after' : 'To pay after'}: {money(Math.abs(nextToPay))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="ml-auto px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-sm cursor-pointer active:scale-95 disabled:opacity-50"
          >
            {busy ? 'Saving…' : edit ? 'Save changes' : 'Save work'}
          </button>
        </div>
      </div>

      {adding && (
        <AddProductSheet
          member={member}
          products={products.filter((p) => !rows.some((r) => r.itemId === p.id))}
          canSaveRate={canSaveRate}
          onClose={() => setAdding(false)}
          onAdd={async (p, rate, saveToWorker) => {
            setRows((list) => [...list, { itemId: p.id, name: p.name, category: p.category, rate, qty: '', extra: !saveToWorker }]);
            if (saveToWorker) await onSaveRate({ itemId: p.id, name: p.name, category: p.category || undefined, rate });
          }}
        />
      )}
    </div>
  );
};

const AddProductSheet: React.FC<{
  member: StaffMember;
  products: { id: string; name: string; category?: string }[];
  canSaveRate: boolean;
  onClose: () => void;
  onAdd: (p: { id: string; name: string; category?: string }, rate: number, saveToWorker: boolean) => Promise<void>;
}> = ({ member, products, canSaveRate, onClose, onAdd }) => {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [rate, setRate] = useState('');
  const [save, setSave] = useState(canSaveRate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = products.filter((p) => nameKeyOf(p.name).includes(nameKeyOf(q))).slice(0, 40);

  const submit = async () => {
    const p = products.find((x) => x.id === sel);
    const r = Number(rate);
    if (!p) return setError('Pick a product.');
    if (!(r > 0)) return setError('Enter the rate per piece.');
    setBusy(true);
    try {
      await onAdd(p, r, save && canSaveRate);
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not add product.');
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={Plus}
      title="Add product"
      subtitle={member.name}
      footer={
        <PrimaryButton tone="indigo" busy={busy} onClick={submit}>
          Add
        </PrimaryButton>
      }
    >
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input className={inputCls + ' pl-9'} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products…" />
      </div>
      <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
        {list.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-400">No products found.</div>
        ) : (
          list.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setSel(p.id);
                setError(null);
              }}
              className={`w-full text-left px-3 py-2.5 flex items-center gap-2 cursor-pointer ${sel === p.id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-slate-800 truncate">{p.name}</div>
                {p.category && <div className="text-[10px] text-slate-400 truncate">{p.category}</div>}
              </div>
              <span className={`text-[11px] font-bold ${sel === p.id ? 'text-indigo-700' : 'text-indigo-500'}`}>
                {sel === p.id ? '✓ Selected' : 'Select'}
              </span>
            </button>
          ))
        )}
      </div>
      <Field label="Rate per piece (₹) *">
        <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="₹ 0" />
      </Field>
      {canSaveRate && (
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} className="w-4 h-4 accent-indigo-600" />
          Save this rate to {member.name} for next time
        </label>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Add / edit staff
// ---------------------------------------------------------------------------
const StaffFormSheet: React.FC<{
  edit?: StaffMember;
  showSalary: boolean;
  products: { id: string; name: string; category?: string }[];
  allAccounts: PartyDirectoryAccount[];
  excludeLinkId?: string;
  onClose: () => void;
  onSave: (d: Omit<StaffMember, 'id' | 'createdAt' | 'nameKey'>) => Promise<void>;
}> = ({ edit, showSalary, products, allAccounts, excludeLinkId, onClose, onSave }) => {
  const [pieceRates, setPieceRates] = useState<PieceRate[]>(edit?.pieceRates || []);
  const [pick, setPick] = useState('');
  const [name, setName] = useState(edit?.name || '');
  const [phone, setPhone] = useState(edit?.phone || '');
  const [work, setWork] = useState(edit?.work || '');
  const [payType, setPayType] = useState<StaffPayType>(edit?.payType || 'monthly');
  const [rate, setRate] = useState(edit?.rate ? String(edit.rate) : '');
  const [joiningDate, setJoiningDate] = useState(edit?.joiningDate || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameChanged = !edit || personNameKey(name) !== personNameKey(edit.name);
  const nameConflict = useMemo(() => {
    if (!nameChanged) return null;
    return findCrossRoleNameConflict(name, allAccounts, {
      excludeRole: 'staff',
      excludeAccountId: edit?.id,
      excludeLinkId,
    });
  }, [nameChanged, name, allAccounts, edit?.id, excludeLinkId]);

  const submit = async () => {
    const r = Number(rate);
    if (!name.trim()) return setError('Name is required.');
    if (nameConflict) return setError(nameConflict.message);
    if (payType === 'piece') {
      if (pieceRates.length === 0) return setError('Add at least one product with its rate per piece.');
      if (pieceRates.some((x) => !(x.rate > 0))) return setError('Enter the rate for every product.');
    } else if (showSalary && !(r > 0)) return setError(payType === 'monthly' ? 'Enter the monthly salary.' : 'Enter the daily wage.');
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(),
        phone: phone.trim(),
        work: work.trim(),
        payType,
        rate: payType === 'piece' ? 0 : showSalary ? r : edit?.rate || 0,
        pieceRates: payType === 'piece' ? pieceRates : undefined,
        joiningDate,
      });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save staff.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={UserPlus}
      title={edit ? 'Edit staff' : 'Add staff'}
      subtitle={edit?.name}
      footer={
        <PrimaryButton tone="indigo" busy={busy} disabled={Boolean(nameConflict)} onClick={submit}>
          {edit ? 'Save changes' : 'Add staff'}
        </PrimaryButton>
      }
    >
      <Field label="Name *">
        <input className={inputCls} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="Staff name" />
      </Field>
      <NameConflictBox conflict={nameConflict} onBeforeOpen={onClose} />
      <div className="grid grid-cols-2 gap-2">
        <Field label="Phone">
          <input className={inputCls} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Work / department">
          <input className={inputCls} value={work} onChange={(e) => setWork(e.target.value)} placeholder="e.g. Assembly" />
        </Field>
      </div>
      <Field label="Pay type">
        <div className="grid grid-cols-3 gap-1.5">
          {(['monthly', 'daily', 'piece'] as StaffPayType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setPayType(t)}
              className={`py-2.5 rounded-lg text-xs font-bold border cursor-pointer transition ${
                payType === t ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {t === 'monthly' ? 'Monthly' : t === 'daily' ? 'Daily wage' : 'Per piece'}
            </button>
          ))}
        </div>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        {showSalary && payType !== 'piece' && (
          <Field label={payType === 'monthly' ? 'Monthly salary (₹) *' : 'Daily wage (₹) *'}>
            <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="₹ 0" />
          </Field>
        )}
        <Field label="Joining date">
          <input className={inputCls} type="date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} />
        </Field>
      </div>
      {payType === 'piece' && (
        <Field label="Rate per piece *">
          <div className="space-y-1.5">
            {pieceRates.map((pr) => (
              <div key={pr.itemId} className="flex items-center gap-2">
                <div className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs">
                  <div className="font-bold text-slate-800 break-words leading-snug">{pr.name}</div>
                  {pr.category && <div className="text-[10px] text-slate-400 truncate">{pr.category}</div>}
                </div>
                <input
                  className={inputCls.replace('w-full', 'w-24 shrink-0')}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={pr.rate || ''}
                  placeholder="₹/pc"
                  onChange={(e) => {
                    const v = Number(e.target.value) || 0;
                    setPieceRates((list) => list.map((x) => (x.itemId === pr.itemId ? { ...x, rate: v } : x)));
                  }}
                />
                <button
                  type="button"
                  aria-label="Remove product"
                  onClick={() => setPieceRates((list) => list.filter((x) => x.itemId !== pr.itemId))}
                  className="w-8 h-8 rounded-lg text-rose-600 hover:bg-rose-50 flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
            <select
              className={inputCls}
              value={pick}
              onChange={(e) => {
                const it = products.find((p) => p.id === e.target.value);
                if (it && !pieceRates.some((x) => x.itemId === it.id)) {
                  setPieceRates((list) => [...list, { itemId: it.id, name: it.name, category: it.category || undefined, rate: 0 }]);
                }
                setPick('');
              }}
            >
              <option value="">＋ Add product…</option>
              {products
                .filter((p) => !pieceRates.some((x) => x.itemId === p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.category ? ` (${p.category})` : ''}
                  </option>
                ))}
            </select>
          </div>
        </Field>
      )}
      <InfoBox>
        {payType === 'monthly'
          ? 'Salary per day = monthly salary ÷ 26. Overtime per hour = per day ÷ 8.'
          : payType === 'daily'
          ? 'Salary = daily wage × days present. Overtime per hour = daily wage ÷ 8.'
          : 'Pay = pieces made × rate per piece for each product. Does not change stock.'}
      </InfoBox>
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Add / edit salary (days present + OT)
// ---------------------------------------------------------------------------
const SalarySheet: React.FC<{
  member: StaffMember;
  edit?: StaffEntry;
  currentToPay: number;
  onClose: () => void;
  onSave: (d: Partial<StaffEntry>) => Promise<void>;
}> = ({ member, edit, currentToPay, onClose, onSave }) => {
  const payType: StaffPayType = edit?.payType || member.payType;
  const [month, setMonth] = useState(edit?.month || currentMonth());
  const [rate, setRate] = useState(String(edit?.rate ?? member.rate ?? ''));
  const [days, setDays] = useState(edit?.days !== undefined ? String(edit.days) : '');
  const [ot, setOt] = useState(edit?.otHours ? String(edit.otHours) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const r = Number(rate) || 0;
  const d = Number(days) || 0;
  const o = Number(ot) || 0;
  const c = calcStaffSalary(payType, r, d, o);
  const nextToPay = Math.round(currentToPay - (edit?.amount || 0) + c.total);

  const submit = async () => {
    if (!/^\d{4}-\d{2}$/.test(month)) return setError('Pick the month.');
    if (!(r > 0)) return setError('Enter the salary rate.');
    if (!(d > 0) && !(o > 0)) return setError('Enter days present.');
    if (d < 0 || o < 0) return setError('Days and hours cannot be negative.');
    setBusy(true);
    setError(null);
    try {
      await onSave({
        kind: 'salary',
        month,
        date: lastDayOfMonth(month),
        days: d,
        otHours: o || undefined,
        rate: r,
        payType,
        amount: c.total,
      });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save salary.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={Plus}
      title={edit ? 'Edit salary' : 'Add salary'}
      subtitle={member.name}
      footer={
        <PrimaryButton tone="indigo" busy={busy} onClick={submit}>
          {edit ? 'Save changes' : 'Add salary'}
        </PrimaryButton>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="Month">
          <input className={inputCls} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </Field>
        <Field label={payType === 'monthly' ? 'Monthly salary (₹)' : 'Daily wage (₹)'}>
          <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Days present *">
          <input className={inputCls} type="number" inputMode="decimal" min="0" step="0.5" value={days} onChange={(e) => { setDays(e.target.value); setError(null); }} placeholder="e.g. 24.5" autoFocus={!edit} />
        </Field>
        <Field label="OT hours">
          <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={ot} onChange={(e) => setOt(e.target.value)} placeholder="0" />
        </Field>
      </div>
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs divide-y divide-dashed divide-slate-200">
        <div className="flex justify-between py-1.5">
          <span className="text-slate-500">{payType === 'monthly' ? `Per day ${plain(r)} ÷ 26` : 'Per day (daily wage)'}</span>
          <b className="font-mono">₹{fmtNum(c.perDay)}</b>
        </div>
        <div className="flex justify-between py-1.5">
          <span>{fmtNum(d)} days × {fmtNum(c.perDay)}</span>
          <b className="font-mono">{money(c.daysAmt)}</b>
        </div>
        <div className="flex justify-between py-1.5">
          <span>OT {fmtNum(o)}h × {fmtNum(c.perHour)} ({fmtNum(c.perDay)} ÷ 8)</span>
          <b className="font-mono">{money(c.otAmt)}</b>
        </div>
        <div className="flex justify-between py-1.5 text-sm font-black">
          <span>Salary for {monthLabel(month)}</span>
          <b className="font-mono text-indigo-700">{money(c.total)}</b>
        </div>
      </div>
      <InfoBox>
        To pay goes from <b>{money(currentToPay)}</b> to <b>{money(nextToPay)}</b>.
      </InfoBox>
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Give advance / Pay salary (add or edit)
// ---------------------------------------------------------------------------
const MoneySheet: React.FC<{
  member: StaffMember;
  kind: 'advance' | 'payment';
  edit?: StaffEntry;
  currentToPay: number;
  showBalance: boolean;
  onClose: () => void;
  onSave: (d: Partial<StaffEntry>, cashAccountId?: string) => Promise<void>;
}> = ({ member, kind, edit, currentToPay, showBalance, onClose, onSave }) => {
  const { permissions: authPerms } = useAuth();
  const cashBank = useCashBank(Boolean(authPerms.canManageCashBank) && !edit);

  const [amount, setAmount] = useState(
    edit ? String(edit.amount) : kind === 'payment' && currentToPay > 0 && showBalance ? String(currentToPay) : ''
  );
  const [date, setDate] = useState(edit?.date || todayISODate());
  const [mode, setMode] = useState<StaffMoneyMode>(edit?.mode || 'cash');
  const [note, setNote] = useState(edit?.note || '');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const matchingAccounts = cashBank.accounts.filter((x) => (mode === 'cash' ? x.type === 'cash' : x.type !== 'cash'));
  const [cashAccountId, setCashAccountId] = useState<string>('');
  useEffect(() => {
    setCashAccountId(matchingAccounts[0]?.id || '');
  }, [mode, cashBank.accounts.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const a = Number(amount) || 0;
  const nextToPay = Math.round(currentToPay + (edit?.amount || 0) - a);

  const submit = async () => {
    if (busy || busyRef.current) return;
    if (!(a > 0)) return setError('Enter the amount.');
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSave({ kind, amount: Math.round(a * 100) / 100, date: date || todayISODate(), mode, note: note.trim() || undefined }, cashAccountId || undefined);
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const title =
    kind === 'payment' && member.payType === 'piece'
      ? edit
        ? 'Edit payment'
        : 'Pay'
      : `${edit ? 'Edit' : kind === 'advance' ? 'Give' : 'Pay'} ${kind === 'advance' ? 'advance' : 'salary'}`;

  return (
    <Sheet
      open
      onClose={onClose}
      tone={kind === 'advance' ? 'amber' : 'emerald'}
      icon={Wallet}
      title={title}
      subtitle={showBalance ? `${member.name} · ${currentToPay < 0 ? 'Advance' : 'To pay'} ${money(Math.abs(currentToPay))}` : member.name}
      footer={
        <PrimaryButton tone={kind === 'advance' ? 'amber' : 'emerald'} busy={busy} onClick={submit}>
          Save
        </PrimaryButton>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount (₹) *">
          <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); }} autoFocus />
        </Field>
        <Field label="Date">
          <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Paid by">
        <div className="grid grid-cols-4 gap-1.5">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`py-2 rounded-lg text-xs font-bold border cursor-pointer transition ${
                mode === m.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </Field>
      {!edit && matchingAccounts.length > 0 && (
        <Field label={mode === 'cash' ? 'Paid from cash account' : 'Paid from bank account'}>
          <select className={inputCls} value={cashAccountId} onChange={(e) => setCashAccountId(e.target.value)}>
            {matchingAccounts.map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
            <option value="">Do not add to Cash & Bank</option>
          </select>
        </Field>
      )}
      <Field label="Note">
        <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
      </Field>
      {showBalance && (
        <InfoBox>
          {nextToPay < 0 ? 'Advance after this: ' : 'To pay after this: '}
          <b>{money(Math.abs(nextToPay))}</b>
        </InfoBox>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Remove entry
// ---------------------------------------------------------------------------
const RemoveEntrySheet: React.FC<{
  member: StaffMember;
  entry: StaffEntry;
  currentToPay: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}> = ({ member, entry, currentToPay, onClose, onConfirm }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const earn = entry.kind === 'salary' || entry.kind === 'work';
  const next = Math.round(earn ? currentToPay - entry.amount : currentToPay + entry.amount);
  const label =
    entry.kind === 'work'
      ? `Work · ${plain(entry.pieces || 0)} pcs`
      : entry.kind === 'salary'
      ? `Salary · ${monthLabel(entry.month)}`
      : `${entry.kind === 'advance' ? 'Advance' : 'Salary paid'} · ${(entry.mode || 'cash').toUpperCase()}`;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not remove entry.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="rose"
      icon={Trash2}
      title="Remove this entry?"
      subtitle={`${label} · ${ddmmyy(entry.date)}`}
      footer={
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="py-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <PrimaryButton tone="rose" busy={busy} onClick={submit}>
            Remove
          </PrimaryButton>
        </div>
      }
    >
      <div className="bg-rose-50 border border-rose-200 rounded-xl px-3 py-2.5 text-sm text-slate-800">
        {member.name}
        <br />
        {currentToPay < 0 ? 'Advance' : 'To pay'}: <b>{money(Math.abs(currentToPay))}</b> → <b>{next < 0 ? 'Advance ' : ''}{money(Math.abs(next))}</b>
      </div>
      <div className="text-xs text-slate-500">This entry will be deleted. This cannot be undone.</div>
      <ErrorBox message={error} />
    </Sheet>
  );
};
