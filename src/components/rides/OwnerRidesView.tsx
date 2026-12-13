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
  FileText,
  Link2,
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
import { useUnifiedParties } from '../../hooks/useUnifiedParties';
import {
  findUnifiedPartyForAccount,
  getLinkableTargetRoles,
} from '../trade/partyDirectory';
import { DuplicateNameDot, LinkAccountSheet } from '../trade/LinkAccountSheet';
import { MergedPartyPage } from '../trade/MergedPartyPage';
import { ShareStatementSheet } from '../trade/ShareStatementSheet';
import { combinedStatementPdf, StatementDateRange } from '../../utils/tradeDocuments';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { ErrorBox } from '../trade/TradeUI';
import { DriverStatementView, RideDetailSheet } from './DriverRidesApp';
import { DriverRowSummary, PayDriverSheet } from './PayDriverSheet';
import { usePartyNavigation } from '../../context/PartyNavigationContext';

type RangeTab = 'today' | 'week' | 'month';

export const OwnerRidesView: React.FC = () => {
  const { role, permissions, teamMembers, realUserUid, realUserName } = useAuth();
  const { showActionToast } = useInventory();
  const canManage = Boolean(permissions.canManageRides);

  const { rides, payments, loaded, error } = useOwnerRides(canManage);

  const [range, setRange] = useState<RangeTab>('today');
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detailRide, setDetailRide] = useState<Ride | null>(null);
  const [selectedDriverUid, setSelectedDriverUid] = useState<string | null>(null);
  const [payingDriverUid, setPayingDriverUid] = useState<string | null>(null);
  const [linkDriverOpen, setLinkDriverOpen] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);

  const {
    parties: unifiedParties,
    allAccounts,
    duplicateAccountKeys,
    links: partyLinks,
    loaded: unifiedLoaded,
    linkAccounts,
  } = useUnifiedParties({ enabled: canManage });

  const { pendingTarget, clearPendingTarget } = usePartyNavigation();
  useEffect(() => {
    if (!pendingTarget || pendingTarget.role !== 'driver') return;
    setSelectedDriverUid(pendingTarget.navKey);
    clearPendingTarget();
  }, [pendingTarget, clearPendingTarget]);

  const linkableTargetRoles = useMemo(
    () => getLinkableTargetRoles('driver', role, permissions),
    [role, permissions]
  );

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

  const matchedDriverParty = useMemo(() => {
    if (!selectedDriver) return null;
    return findUnifiedPartyForAccount(unifiedParties, {
      role: 'driver',
      uid: selectedDriver.uid,
    });
  }, [unifiedParties, selectedDriver]);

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
    if (!unifiedLoaded) {
      return (
        <div className="max-w-3xl mx-auto py-16 flex justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" />
        </div>
      );
    }
    if (matchedDriverParty && matchedDriverParty.roles.length >= 2) {
      return (
        <MergedPartyPage
          party={matchedDriverParty}
          primaryRole="driver"
          backLabel="Rides"
          onBack={() => setSelectedDriverUid(null)}
        />
      );
    }
    const driverEntryDates = [
      ...selectedDriver.rides.filter((r) => r.status === 'approved').map((r) => r.rideDate),
      ...selectedDriver.payments.map((p) => p.date),
    ];
    const hasDriverEntries = driverEntryDates.length > 0;

    const handleShareDriverStatement = async (range: StatementDateRange) => {
      if (sharingPdf) return;
      setSharingPdf(true);
      try {
        const blob = combinedStatementPdf({
          partyName: selectedDriver.name,
          driverRides: selectedDriver.rides,
          driverPayments: selectedDriver.payments,
          dateRange: range,
        });
        const safeName = selectedDriver.name.replace(/\s+/g, '_') || 'Driver';
        await shareOrDownloadPdf(
          blob,
          `Statement_${safeName}.pdf`,
          `${selectedDriver.name} — Statement`,
          'share'
        );
        setStatementOpen(false);
      } catch (err: any) {
        setActionError(err?.message || 'Could not generate statement PDF.');
      } finally {
        setSharingPdf(false);
      }
    };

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
          ownerTopSlot={
            linkableTargetRoles.length > 0 ? (
              <button
                type="button"
                onClick={() => setLinkDriverOpen(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer active:scale-95 transition shadow-2xs"
              >
                <Link2 className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                <span>Link to another account</span>
              </button>
            ) : undefined
          }
          ownerBottomSlot={
            hasDriverEntries ? (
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
            ) : undefined
          }
        />
        <ShareStatementSheet
          open={statementOpen}
          onClose={() => setStatementOpen(false)}
          tone="indigo"
          entryDates={driverEntryDates}
          busy={sharingPdf}
          onShare={handleShareDriverStatement}
        />
        {linkDriverOpen && (
          <LinkAccountSheet
            title="Link to another account"
            source={{ role: 'driver', accountId: selectedDriver.uid, name: selectedDriver.name }}
            allowedRoles={linkableTargetRoles}
            allAccounts={allAccounts}
            links={partyLinks}
            tone="indigo"
            onClose={() => setLinkDriverOpen(false)}
            onLink={async (target) => {
              await linkAccounts(
                { role: 'driver', accountId: selectedDriver.uid, name: selectedDriver.name },
                target
              );
              showActionToast('Accounts linked', `${selectedDriver.name} · ${target.name}`, 'success');
            }}
          />
        )}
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
                      <div className="flex items-center gap-1.5 min-w-0">
                        <div className="text-sm font-bold text-slate-900 truncate">{d.name}</div>
                        {duplicateAccountKeys.has(`driver:${d.uid}`) && <DuplicateNameDot />}
                      </div>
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
