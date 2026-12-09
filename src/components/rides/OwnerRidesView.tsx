// Owner / manager Rides view (visible only when permissions.canManageRides is true):
// - 2 top KPI cards: TO PAY ON <last day of this month> + <MONTH> approved rides
// - "Waiting for your OK" amber card with Approve (emerald) & Reject (rose)
// - Segmented Today / This week / This month approved rides list with total
// - "Drivers" list with per-driver due / Settled + Pay sheet -> WhatsApp statement offer
// Note: No owner "Add ride" button by design (scheduled for a future phase).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  Loader2,
  MessageCircle,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useInventory } from '../../context/InventoryContext';
import { DriverPayment, DriverPaymentMode, Ride } from '../../types/inventory';
import { decideRideStatus, recordDriverPayment, useOwnerRides } from '../../hooks/useRides';
import { mirrorPaymentToCashBank, useCashBank } from '../../hooks/useCashBank';
import {
  buildDriverStatement,
  buildDriverWhatsAppUrl,
  computeDriverDue,
  driverStatementPdf,
  fmtDayMon,
  fmtDayMonYear,
  fmtMonthLong,
  fmtMonthLongYear,
  fmtMonthShort,
  fmtRupees,
  getDriverInitials,
  istCurrentMonth,
  istTodayISO,
  istWeekStartISO,
  lastDayOfMonthISO,
} from '../../utils/ridesUtils';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { ErrorBox, Field, PrimaryButton, Sheet, inputCls } from '../trade/TradeUI';
import { DriverStatementView, RideDetailSheet } from './DriverRidesApp';

type RangeTab = 'today' | 'week' | 'month';

const PAY_MODES: { id: DriverPaymentMode; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: 'bank', label: 'Bank' },
];

interface DriverRowSummary {
  uid: string;
  name: string;
  ridesThisMonth: number;
  due: number;
  rides: Ride[];
  payments: DriverPayment[];
}

export const OwnerRidesView: React.FC = () => {
  const { permissions, teamMembers, realUserUid, realUserName } = useAuth();
  const { showActionToast } = useInventory();
  const canManage = Boolean(permissions.canManageRides);

  const { rides, payments, loaded, error } = useOwnerRides(canManage);

  const [range, setRange] = useState<RangeTab>('today');
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detailRide, setDetailRide] = useState<Ride | null>(null);
  const [selectedDriverUid, setSelectedDriverUid] = useState<string | null>(null);
  const [payingDriverUid, setPayingDriverUid] = useState<string | null>(null);

  const todayISO = istTodayISO();
  const weekStartISO = istWeekStartISO();
  const currentMonth = istCurrentMonth();
  const lastDayISO = lastDayOfMonthISO(currentMonth);

  // Build driver directory from active Driver profiles + any driver UIDs present in rides/payments
  const drivers = useMemo<DriverRowSummary[]>(() => {
    const map = new Map<string, { uid: string; name: string }>();

    for (const m of teamMembers) {
      if (m.role === 'driver' && m.status === 'active') {
        map.set(m.uid, { uid: m.uid, name: m.displayName || m.email || 'Driver' });
      }
    }
    for (const r of rides) {
      if (r.driverUid && !map.has(r.driverUid)) {
        map.set(r.driverUid, { uid: r.driverUid, name: r.driverName || 'Driver' });
      }
    }
    for (const p of payments) {
      if (p.driverUid && !map.has(p.driverUid)) {
        map.set(p.driverUid, { uid: p.driverUid, name: p.driverName || 'Driver' });
      }
    }

    const list: DriverRowSummary[] = [];
    map.forEach(({ uid, name }) => {
      const dRides = rides.filter((r) => r.driverUid === uid);
      const dPayments = payments.filter((p) => p.driverUid === uid);
      const ridesThisMonth = dRides.filter(
        (r) => r.status === 'approved' && r.month === currentMonth
      ).length;
      const due = computeDriverDue(dRides, dPayments);
      list.push({ uid, name, ridesThisMonth, due, rides: dRides, payments: dPayments });
    });

    return list.sort((a, b) => b.due - a.due || a.name.localeCompare(b.name));
  }, [teamMembers, rides, payments, currentMonth]);

  const totalDueAllDrivers = useMemo(
    () => Math.round(drivers.reduce((sum, d) => sum + Math.max(0, d.due), 0)),
    [drivers]
  );

  const monthApprovedRides = useMemo(
    () => rides.filter((r) => r.status === 'approved' && r.month === currentMonth),
    [rides, currentMonth]
  );
  const monthApprovedTotal = useMemo(
    () => Math.round(monthApprovedRides.reduce((sum, r) => sum + (Number(r.charge) || 0), 0)),
    [monthApprovedRides]
  );

  const pendingRides = useMemo(
    () => rides.filter((r) => r.status === 'pending'),
    [rides]
  );

  const filteredApprovedRides = useMemo(() => {
    return rides.filter((r) => {
      if (r.status !== 'approved') return false;
      if (range === 'today') return r.rideDate === todayISO;
      if (range === 'week') return r.rideDate >= weekStartISO && r.rideDate <= todayISO;
      return r.month === currentMonth;
    });
  }, [rides, range, todayISO, weekStartISO, currentMonth]);

  const filteredApprovedTotal = useMemo(
    () => Math.round(filteredApprovedRides.reduce((sum, r) => sum + (Number(r.charge) || 0), 0)),
    [filteredApprovedRides]
  );

  const handleDecision = async (ride: Ride, decision: 'approved' | 'rejected') => {
    if (decidingId) return;
    setDecidingId(ride.id);
    setActionError(null);
    try {
      await decideRideStatus(ride.id, decision, {
        uid: realUserUid,
        name: realUserName || 'Owner',
      });
      showActionToast(
        decision === 'approved' ? 'Ride approved' : 'Ride rejected',
        `${ride.driverName} · ${fmtRupees(ride.charge)}`,
        decision === 'approved' ? 'success' : 'error'
      );
    } catch (err: any) {
      setActionError(err?.message || 'Could not update ride.');
    } finally {
      setDecidingId(null);
    }
  };

  const selectedDriver = useMemo(
    () => (selectedDriverUid ? drivers.find((d) => d.uid === selectedDriverUid) || null : null),
    [drivers, selectedDriverUid]
  );

  const payingDriver = useMemo(
    () => (payingDriverUid ? drivers.find((d) => d.uid === payingDriverUid) || null : null),
    [drivers, payingDriverUid]
  );

  useEffect(() => {
    if (selectedDriverUid) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [selectedDriverUid]);

  if (!canManage) {
    return (
      <div className="max-w-3xl mx-auto bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
        Your role cannot manage Rides.
      </div>
    );
  }

  const paySheet = payingDriver ? (
    <PayDriverSheet
      driver={payingDriver}
      currentMonth={currentMonth}
      actor={{ uid: realUserUid, name: realUserName || 'Owner' }}
      onClose={() => setPayingDriverUid(null)}
      onPaid={(amount) => {
        showActionToast(
          'Driver paid',
          `${payingDriver.name} · ${fmtRupees(amount)}`,
          'success'
        );
      }}
    />
  ) : null;

  if (selectedDriver) {
    return (
      <>
        <DriverStatementView
          key={selectedDriver.uid}
          mode="owner"
          driverName={selectedDriver.name}
          rides={selectedDriver.rides}
          payments={selectedDriver.payments}
          loaded={loaded}
          error={error || actionError}
          onBack={() => setSelectedDriverUid(null)}
          onDecideRide={handleDecision}
          decidingId={decidingId}
          onPay={() => setPayingDriverUid(selectedDriver.uid)}
        />
        {paySheet}
      </>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5 pb-16">
      {/* Page Header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
          Rides
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
          Auto trips &amp; driver payments
        </p>
      </div>

      {error && <ErrorBox message={error} />}
      {actionError && <ErrorBox message={actionError} />}

      {/* Two Summary Cards */}
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            To pay on {fmtDayMon(lastDayISO)}
          </div>
          <div
            className={`text-xl sm:text-2xl font-black font-mono tabular-nums mt-1 ${
              totalDueAllDrivers > 0 ? 'text-rose-600' : 'text-emerald-600'
            }`}
          >
            {fmtRupees(totalDueAllDrivers)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {drivers.length} {drivers.length === 1 ? 'driver' : 'drivers'}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            {fmtMonthLong(currentMonth)}
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 font-mono tabular-nums mt-1">
            {fmtRupees(monthApprovedTotal)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {monthApprovedRides.length} {monthApprovedRides.length === 1 ? 'ride' : 'rides'}
          </div>
        </div>
      </div>

      {/* Waiting for your OK (Amber Card) */}
      {pendingRides.length > 0 && (
        <section className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 space-y-3 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-600 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900">Waiting for your OK</h2>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300 font-mono tabular-nums">
              {pendingRides.length}
            </span>
          </div>

          <div className="space-y-2.5">
            {pendingRides.map((ride) => {
              const busy = decidingId === ride.id;
              return (
                <div
                  key={ride.id}
                  className="bg-white rounded-xl border border-amber-200/80 p-3.5 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-900">
                          {ride.driverName}
                        </span>
                        <span className="text-xs text-slate-500">
                          · {fmtDayMon(ride.rideDate)}
                        </span>
                      </div>
                      <div className="mt-1.5 space-y-0.5 text-xs text-slate-700">
                        {ride.stops.map((s, idx) => (
                          <div key={`${ride.id}-pend-stop-${idx}`} className="flex items-center justify-between gap-2">
                            <span className="truncate">{s.transportName}</span>
                            <span className="text-slate-500 font-mono tabular-nums shrink-0">
                              {s.parcels} {s.parcels === 1 ? 'parcel' : 'parcels'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="text-base font-black text-slate-900 font-mono tabular-nums shrink-0">
                      {fmtRupees(ride.charge)}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100">
                    <button
                      type="button"
                      disabled={Boolean(decidingId)}
                      onClick={() => handleDecision(ride, 'approved')}
                      className="min-h-[42px] py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98] disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(decidingId)}
                      onClick={() => handleDecision(ride, 'rejected')}
                      className="min-h-[42px] py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98] disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Approved Rides with Segmented Filter: Today / This week / This month */}
      <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="p-3.5 border-b border-slate-100 space-y-3">
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'week', label: 'This week' },
                { id: 'month', label: 'This month' },
              ] as { id: RangeTab; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRange(tab.id)}
                className={`py-2 px-2 rounded-lg text-xs font-bold transition cursor-pointer ${
                  range === tab.id
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {!loaded ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading rides…</span>
          </div>
        ) : filteredApprovedRides.length === 0 ? (
          <div className="py-8 px-4 text-center text-xs text-slate-500">
            No approved rides{' '}
            {range === 'today' ? 'today' : range === 'week' ? 'this week' : 'this month'}.
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100">
              {filteredApprovedRides.map((ride) => (
                <button
                  key={ride.id}
                  type="button"
                  onClick={() => setDetailRide(ride)}
                  className="w-full text-left px-4 py-3 hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-900">{ride.driverName}</span>
                      <span className="text-xs text-slate-400">· {fmtDayMon(ride.rideDate)}</span>
                    </div>
                    <div className="mt-1 space-y-0.5 text-xs text-slate-600">
                      {ride.stops.map((s, idx) => (
                        <div key={`${ride.id}-app-stop-${idx}`} className="truncate">
                          {s.transportName}{' '}
                          <span className="text-slate-400">
                            ({s.parcels} {s.parcels === 1 ? 'parcel' : 'parcels'})
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="text-sm font-bold text-slate-900 font-mono tabular-nums shrink-0">
                    {fmtRupees(ride.charge)}
                  </div>
                </button>
              ))}
            </div>

            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs font-bold">
              <span className="text-slate-600">
                Total · {filteredApprovedRides.length}{' '}
                {filteredApprovedRides.length === 1 ? 'ride' : 'rides'}
              </span>
              <span className="text-slate-900 font-mono tabular-nums text-sm">
                {fmtRupees(filteredApprovedTotal)}
              </span>
            </div>
          </>
        )}
      </section>

      {/* Drivers Card */}
      <section className="space-y-2.5">
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-slate-500" />
              <h2 className="text-sm font-bold text-slate-900">Drivers</h2>
            </div>
            <span className="text-xs text-slate-400 font-medium">
              {drivers.length} {drivers.length === 1 ? 'driver' : 'drivers'}
            </span>
          </div>

          {drivers.length === 0 ? (
            <div className="py-8 px-4 text-center text-xs text-slate-500">
              No drivers yet. When a driver signs in with Google, approve them with the Driver role in Roles &amp; Team.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {drivers.map((d) => (
                <div
                  key={d.uid}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedDriverUid(d.uid)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedDriverUid(d.uid);
                    }
                  }}
                  aria-label={`Open ${d.name}'s statement`}
                  className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-10 h-10 rounded-full bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                      {getDriverInitials(d.name)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 truncate">{d.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {d.ridesThisMonth} {d.ridesThisMonth === 1 ? 'ride' : 'rides'} in{' '}
                        {fmtMonthShort(currentMonth)}
                      </div>
                    </div>
                  </div>

                  {d.due > 0 ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-sm font-bold text-rose-600 font-mono tabular-nums">
                        {fmtRupees(d.due)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPayingDriverUid(d.uid);
                        }}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition cursor-pointer active:scale-95"
                      >
                        Pay
                      </button>
                      <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                        Settled
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="text-xs text-slate-500 px-1 leading-relaxed">
          Pay once at month end, like staff. It closes his month and sends him his statement on WhatsApp.
        </p>
      </section>

      {/* Ride Detail Sheet */}
      {detailRide && (
        <RideDetailSheet ride={detailRide} onClose={() => setDetailRide(null)} />
      )}

      {/* Pay Driver Sheet */}
      {paySheet}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Pay Driver Bottom Sheet (saves payment -> offers Send statement on WhatsApp)
// ---------------------------------------------------------------------------

const PayDriverSheet: React.FC<{
  driver: DriverRowSummary;
  currentMonth: string;
  actor: { uid: string; name: string };
  onClose: () => void;
  onPaid: (amount: number) => void;
}> = ({ driver, currentMonth, actor, onClose, onPaid }) => {
  const [amount, setAmount] = useState<string>(driver.due > 0 ? String(Math.round(driver.due)) : '');
  const [mode, setMode] = useState<DriverPaymentMode>('cash');
  const { permissions } = useAuth();
  const cashBank = useCashBank(Boolean(permissions.canManageCashBank));
  const matchingAccounts = cashBank.accounts.filter((a) => (mode === 'cash' ? a.type === 'cash' : a.type !== 'cash'));
  const [cashAccountId, setCashAccountId] = useState<string>('');
  useEffect(() => {
    setCashAccountId(matchingAccounts[0]?.id || '');
  }, [mode, cashBank.accounts.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [date, setDate] = useState<string>(istTodayISO());
  const [note, setNote] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [savedPayment, setSavedPayment] = useState<DriverPayment | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const handleSave = async () => {
    if (busy || busyRef.current) return;
    setError(null);
    const num = Math.round(Number(amount));
    if (!Number.isFinite(num) || num <= 0) {
      setError('Enter an amount more than ₹0.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const id = await recordDriverPayment({
        driverUid: driver.uid,
        driverName: driver.name,
        type: 'payment',
        amount: num,
        mode,
        date: date || istTodayISO(),
        month: currentMonth,
        note,
        actor,
      });
      let mirrorMsg: string | null = null;
      if (cashAccountId) {
        mirrorMsg = await mirrorPaymentToCashBank(actor, {
          accountId: cashAccountId,
          date: date || istTodayISO(),
          amount: num,
          title: driver.name,
          note: `Rides ${fmtMonthLongYear(currentMonth)}`,
          linkType: 'driver_payment',
          linkId: id,
        });
      }
      if (mirrorMsg) setError(`Payment saved, but it was not added to Cash & Bank: ${mirrorMsg}`);
      const created: DriverPayment = {
        id,
        driverUid: driver.uid,
        driverName: driver.name,
        type: 'payment',
        amount: num,
        mode,
        date: date || istTodayISO(),
        month: currentMonth,
        note: note.trim(),
        createdByUid: actor.uid,
        createdByName: actor.name,
        createdAt: new Date(),
      };
      setSavedPayment(created);
      onPaid(num);
    } catch (err: any) {
      setError(err?.message || 'Could not record payment.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // Build updated statement including the just-saved payment so WhatsApp/PDF reflect settlement immediately
  const updatedStatement = useMemo(() => {
    if (!savedPayment) return null;
    const alreadyHas = driver.payments.some((p) => p.id === savedPayment.id);
    const mergedPayments = alreadyHas ? driver.payments : [...driver.payments, savedPayment];
    return buildDriverStatement(driver.rides, mergedPayments, currentMonth);
  }, [savedPayment, driver.rides, driver.payments, currentMonth]);

  if (savedPayment && updatedStatement) {
    const waHref = buildDriverWhatsAppUrl(driver.name, updatedStatement);
    const handlePdf = async () => {
      if (downloadingPdf) return;
      setDownloadingPdf(true);
      try {
        const blob = driverStatementPdf(driver.name, updatedStatement);
        const safeName = driver.name.replace(/\s+/g, '_') || 'Driver';
        await shareOrDownloadPdf(
          blob,
          `Rides_${safeName}_${currentMonth}.pdf`,
          `${driver.name} — Rides Statement (${fmtMonthLongYear(currentMonth)})`,
          'download'
        );
      } finally {
        setDownloadingPdf(false);
      }
    };

    return (
      <Sheet
        open
        onClose={onClose}
        tone="emerald"
        icon={CheckCircle2}
        title="Payment saved"
        subtitle={`${driver.name} · ${fmtMonthLongYear(currentMonth)}`}
        footer={
          <button
            type="button"
            onClick={onClose}
            className="w-full py-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-bold hover:bg-slate-50 cursor-pointer"
          >
            Done
          </button>
        }
      >
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 text-center space-y-1">
          <div className="text-xs font-semibold text-emerald-700">Paid to {driver.name}</div>
          <div className="text-2xl font-black text-emerald-700 font-mono tabular-nums">
            {fmtRupees(savedPayment.amount)}
          </div>
          <div className="text-[11px] text-emerald-700/80">
            {fmtDayMonYear(savedPayment.date)} · {mode.toUpperCase()}
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-2 transition active:scale-[0.99]"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Send statement on WhatsApp</span>
          </a>

          <button
            type="button"
            onClick={handlePdf}
            disabled={downloadingPdf}
            className="w-full py-2.5 px-4 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
          >
            {downloadingPdf ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>Download statement PDF</span>
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      open
      onClose={onClose}
      tone="slate"
      icon={Wallet}
      title={`Pay ${driver.name}`}
      subtitle={`For ${fmtMonthLongYear(currentMonth)} · Due ${fmtRupees(driver.due)}`}
      footer={
        <PrimaryButton tone="slate" busy={busy} onClick={handleSave}>
          Save payment
        </PrimaryButton>
      }
    >
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Amount (₹) *">
          <input
            type="number"
            inputMode="numeric"
            min="1"
            step="1"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
            className={`${inputCls} font-mono tabular-nums font-bold`}
            autoFocus
          />
        </Field>
        <Field label="Date">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputCls}
          />
        </Field>
      </div>

      <Field label="Mode">
        <div className="grid grid-cols-3 gap-2">
          {PAY_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`min-h-[42px] py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                mode === m.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </Field>
      {permissions.canManageCashBank && matchingAccounts.length > 0 && (
        <Field label={mode === 'cash' ? 'Paid from cash account' : 'Paid from bank account'}>
          <select
            value={cashAccountId}
            onChange={(e) => setCashAccountId(e.target.value)}
            className={inputCls}
          >
            {matchingAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
            <option value="">Do not add to Cash & Bank</option>
          </select>
        </Field>
      )}

      <Field label="Note">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional note (e.g. UTR or month-end settlement)"
          className={inputCls}
        />
      </Field>

      <ErrorBox message={error} />
    </Sheet>
  );
};
