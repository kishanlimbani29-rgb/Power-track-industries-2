// Two-screen mobile-first interface for active Driver users ONLY:
// Screen 1: "My rides" (statement like customer statement, Waiting for OK card, Share & PDF)
// Screen 2: "Add ride" / "Edit ride" (configured date window from ride_settings/config, multi-stop transports with inline add, charge)
// Drivers have no side menu, no dashboard, and no access to any other page.

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Lock,
  LogOut,
  MessageCircle,
  Pencil,
  Plus,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { DriverPayment, Ride, RideDaysBack, RideStop, RideTransport } from '../../types/inventory';
import {
  createDriverRide,
  createOrReuseRideTransport,
  RidesActor,
  updateDriverPendingRide,
  useDriverRides,
} from '../../hooks/useRides';
import {
  buildDriverStatement,
  buildDriverWhatsAppUrl,
  computeDriverDue,
  DEFAULT_DRIVER_DAYS_BACK,
  driverAllowedDateOptions,
  driverStatementPdf,
  driverWindowCutoffISO,
  fmtDayMon,
  fmtDayMonYear,
  fmtDDMMYY,
  fmtMonthLong,
  fmtMonthLongYear,
  fmtRupees,
  fmtTableRupees,
  fmtTimestampIST,
  getDriverInitials,
  isDateInDriverWindow,
  istCurrentMonth,
  istTodayISO,
  paymentModeLabel,
} from '../../utils/ridesUtils';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { ErrorBox, Sheet, useBackClose, useToast } from '../trade/TradeUI';

const ADD_NEW_TRANSPORT_VALUE = '__add_new_transport__';

export interface StopRowDraft {
  key: string;
  transportId: string;
  parcels: string;
}

export interface StopRowError {
  transport?: string;
  parcels?: string;
}

export const makeStopKey = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export function validateRideStopRows(
  rows: StopRowDraft[],
  transports: RideTransport[]
): {
  stops: RideStop[];
  rowErrors: Record<string, StopRowError>;
  hasError: boolean;
} {
  const rowErrors: Record<string, StopRowError> = {};
  let hasError = false;
  const seen = new Set<string>();
  const stops: RideStop[] = [];

  for (const row of rows) {
    const err: StopRowError = {};
    if (!row.transportId) {
      err.transport = 'Choose a transport.';
      hasError = true;
    } else if (seen.has(row.transportId)) {
      err.transport = 'Already chosen above.';
      hasError = true;
    } else {
      seen.add(row.transportId);
    }

    const p = parseInt(row.parcels, 10);
    if (!row.parcels || !Number.isFinite(p) || p < 1) {
      err.parcels = 'Enter 1 or more.';
      hasError = true;
    }

    if (err.transport || err.parcels) {
      rowErrors[row.key] = err;
    } else {
      const t = transports.find((x) => x.id === row.transportId);
      if (!t) {
        rowErrors[row.key] = { transport: 'Choose a transport.' };
        hasError = true;
      } else {
        stops.push({ transportId: t.id, transportName: t.name, parcels: p });
      }
    }
  }

  return { stops, rowErrors, hasError };
}

export interface DriverStatementViewProps {
  mode: 'driver' | 'owner';
  driverName: string;
  rides: Ride[];
  payments: DriverPayment[];
  loaded: boolean;
  error?: string | null;
  // Driver-mode props
  isTestingRole?: boolean;
  driverDaysBack?: RideDaysBack;
  onSignOut?: () => void;
  onAddRide?: () => void;
  onEditRide?: (ride: Ride) => void;
  resetMonthKey?: number;
  // Owner-mode props
  onBack?: () => void;
  onDecideRide?: (ride: Ride, decision: 'approved' | 'rejected') => void | Promise<void>;
  decidingId?: string | null;
  onPay?: () => void;
  ownerTopSlot?: React.ReactNode;
  ownerBottomSlot?: React.ReactNode;
}

export const DriverStatementView: React.FC<DriverStatementViewProps> = ({
  mode,
  driverName,
  rides,
  payments,
  loaded,
  error,
  isTestingRole = false,
  driverDaysBack = DEFAULT_DRIVER_DAYS_BACK,
  onSignOut,
  onAddRide,
  onEditRide,
  resetMonthKey = 0,
  onBack,
  onDecideRide,
  decidingId = null,
  onPay,
  ownerTopSlot,
  ownerBottomSlot,
}) => {
  const toast = useToast();
  const [selectedMonth, setSelectedMonth] = useState<string>(() => istCurrentMonth());
  const [detailRide, setDetailRide] = useState<Ride | null>(null);
  const [detailPayment, setDetailPayment] = useState<DriverPayment | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  useEffect(() => {
    if (resetMonthKey > 0) {
      setSelectedMonth(istCurrentMonth());
    }
  }, [resetMonthKey]);

  const statement = useMemo(
    () => buildDriverStatement(rides, payments, selectedMonth),
    [rides, payments, selectedMonth]
  );

  const overallDue = useMemo(
    () => computeDriverDue(rides, payments),
    [rides, payments]
  );

  // Keep selectedMonth valid if availableMonths changes
  useEffect(() => {
    if (statement.availableMonths.length > 0 && !statement.availableMonths.includes(selectedMonth)) {
      setSelectedMonth(statement.availableMonths[0]);
    }
  }, [statement.availableMonths, selectedMonth]);

  const handleDownloadPdf = async () => {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const blob = driverStatementPdf(driverName, statement);
      const safeName = driverName.replace(/\s+/g, '_') || 'Driver';
      await shareOrDownloadPdf(
        blob,
        `Rides_${safeName}_${statement.month}.pdf`,
        `${driverName} — Rides Statement (${fmtMonthLongYear(statement.month)})`,
        'download'
      );
    } catch (err: any) {
      toast.show('Could not create PDF', err?.message || 'Please try again.', true);
    } finally {
      setDownloadingPdf(false);
    }
  };

  const waHref = buildDriverWhatsAppUrl(driverName, statement);
  const isOwnerMode = mode === 'owner';

  const content = (
    <>
      {/* Header */}
      <header className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {isOwnerMode && onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to Rides"
              className="min-h-[44px] min-w-[44px] -ml-1 rounded-xl text-slate-600 hover:bg-slate-100 flex items-center justify-center transition cursor-pointer shrink-0 active:scale-95"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div className="w-11 h-11 rounded-full bg-slate-900 text-white font-bold text-sm flex items-center justify-center shrink-0">
            {getDriverInitials(driverName)}
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-slate-900 truncate leading-tight">
              {driverName}
            </h1>
            <p className="text-xs text-slate-500 truncate mt-0.5">
              {isOwnerMode ? 'Statement · paid at month end' : 'My rides · paid at month end'}
            </p>
          </div>
        </div>

        {!isOwnerMode && onSignOut && (
          <button
            type="button"
            onClick={() => onSignOut()}
            title="Sign out"
            aria-label="Sign out"
            className="min-h-[44px] min-w-[44px] px-3 rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-rose-600 hover:bg-rose-50 hover:border-rose-200 flex items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer shrink-0 active:scale-95"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        )}
      </header>

      {isOwnerMode && ownerTopSlot}

      {error && <ErrorBox message={error} />}

      {/* Full-width Navy Add Ride Button (Driver mode only) */}
      {!isOwnerMode && onAddRide && (
        <button
          type="button"
          onClick={onAddRide}
          className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition cursor-pointer active:scale-[0.99]"
        >
          <Plus className="w-4 h-4" />
          <span>Add ride</span>
        </button>
      )}

      {/* Waiting for OK Card (Amber) — Hidden when empty */}
      {statement.waitingForOk.length > 0 && (
        <section className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 space-y-3 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Clock className="w-4 h-4 text-amber-600 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900">Waiting for OK</h2>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300 font-mono tabular-nums">
              {statement.waitingForOk.length}
            </span>
          </div>

          <div className="space-y-2">
            {statement.waitingForOk.map((ride) => {
              const isRejected = ride.status === 'rejected';
              const isPending = ride.status === 'pending';
              const showOwnerActions = isOwnerMode && isPending && Boolean(onDecideRide);
              const busy = decidingId === ride.id;

              return (
                <div
                  key={ride.id}
                  className="bg-white rounded-xl border border-amber-200/80 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setDetailRide(ride)}
                    className="w-full text-left p-3 hover:bg-amber-50/40 active:bg-amber-50 transition cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-slate-900">
                            {fmtDayMon(ride.rideDate)}
                          </span>
                          {isRejected && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              Rejected
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-700 mt-1 space-y-0.5">
                          {ride.stops.map((s, idx) => (
                            <div key={`${ride.id}-stop-${idx}`} className="truncate">
                              {s.transportName}{' '}
                              <span className="text-slate-500">
                                ({s.parcels} {s.parcels === 1 ? 'parcel' : 'parcels'})
                              </span>
                            </div>
                          ))}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-1">
                          {ride.totalParcels} {ride.totalParcels === 1 ? 'parcel' : 'parcels'} total
                        </div>
                      </div>
                      <div
                        className={`text-sm font-bold font-mono tabular-nums shrink-0 ${
                          isRejected ? 'text-slate-400 line-through' : 'text-slate-900'
                        }`}
                      >
                        {fmtRupees(ride.charge)}
                      </div>
                    </div>
                  </button>

                  {showOwnerActions && onDecideRide && (
                    <div className="grid grid-cols-2 gap-2 px-3 pb-3 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={Boolean(decidingId)}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDecideRide(ride, 'approved');
                        }}
                        className="min-h-[42px] py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98] disabled:opacity-50"
                      >
                        {busy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>Approve</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(decidingId)}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDecideRide(ride, 'rejected');
                        }}
                        className="min-h-[42px] py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98] disabled:opacity-50"
                      >
                        {busy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <X className="w-3.5 h-3.5" />
                        )}
                        <span>Reject</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <p className="text-[11px] text-amber-800/90 font-medium">
            Goes into the statement once approved
          </p>
        </section>
      )}

      {/* Statement Header */}
      <section className="space-y-3 pt-1">
        <div>
          <h2 className="text-base font-bold text-slate-900">Statement</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Every ride and payment, with balance
          </p>
        </div>

        {/* Month select + Green Share + Download PDF icon button */}
        <div className="flex items-center gap-2">
          <select
            value={statement.month}
            onChange={(e) => setSelectedMonth(e.target.value)}
            aria-label="Select month"
            className="flex-1 min-h-[44px] px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 cursor-pointer"
          >
            {statement.availableMonths.map((ym) => (
              <option key={ym} value={ym}>
                {fmtMonthLongYear(ym)}
              </option>
            ))}
          </select>

          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition shrink-0 active:scale-95"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Share</span>
          </a>

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={downloadingPdf}
            title="Download PDF"
            aria-label="Download PDF"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 flex items-center justify-center transition cursor-pointer shrink-0 active:scale-95 disabled:opacity-50"
          >
            {downloadingPdf ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
          </button>
        </div>

        {/* 3 Small KPI Cards: EARNED | PAID | DUE */}
        <div className="grid grid-cols-3 gap-2">
          <div className="bg-white rounded-2xl border border-slate-200 px-3 py-2.5 text-center shadow-2xs">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Earned
            </div>
            <div className="text-sm sm:text-base font-bold text-slate-900 font-mono tabular-nums mt-0.5 truncate">
              {fmtRupees(statement.earned)}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 px-3 py-2.5 text-center shadow-2xs">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Paid
            </div>
            <div className="text-sm sm:text-base font-bold text-emerald-600 font-mono tabular-nums mt-0.5 truncate">
              {fmtRupees(statement.paid)}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 px-3 py-2.5 text-center shadow-2xs">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Due
            </div>
            <div
              className={`text-sm sm:text-base font-bold font-mono tabular-nums mt-0.5 truncate ${
                statement.closingDue > 0 ? 'text-rose-600' : 'text-emerald-600'
              }`}
            >
              {fmtRupees(Math.max(0, statement.closingDue))}
            </div>
          </div>
        </div>

        {/* Ledger Table: DATE | DETAIL | RIDE | PAID | BAL */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          {!loaded ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading statement…</span>
            </div>
          ) : (
            <table className="w-full table-fixed text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 pl-2.5 sm:pl-3 pr-1 w-[17%]">Date</th>
                  <th className="py-2.5 px-1">Detail</th>
                  <th className="py-2.5 px-0.5 text-right w-[16%]">Ride</th>
                  <th className="py-2.5 px-0.5 text-right w-[16%]">Paid</th>
                  <th className="py-2.5 pl-1 pr-2.5 sm:pr-3 text-right w-[18%]">Bal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[11px] sm:text-xs">
                {statement.rows.map((row) => {
                  const tappable = row.kind === 'ride' || row.kind === 'payment';
                  return (
                    <tr
                      key={row.id}
                      onClick={() => {
                        if (row.kind === 'ride' && row.ride) setDetailRide(row.ride);
                        if (row.kind === 'payment' && row.payment) setDetailPayment(row.payment);
                      }}
                      className={
                        tappable
                          ? 'hover:bg-slate-50 active:bg-slate-100 cursor-pointer transition'
                          : 'bg-slate-50/40'
                      }
                    >
                      <td className="py-2.5 pl-2.5 sm:pl-3 pr-1 align-top text-[10px] sm:text-xs text-slate-500 whitespace-nowrap font-mono tabular-nums">
                        {row.kind === 'opening' ? '–' : fmtDDMMYY(row.date)}
                      </td>
                      <td className="py-2.5 px-1 align-top min-w-0">
                        <div
                          className={`font-semibold leading-snug break-words ${
                            row.kind === 'payment'
                              ? 'text-emerald-700'
                              : row.kind === 'opening'
                              ? 'text-slate-600'
                              : 'text-slate-900'
                          }`}
                        >
                          {row.detail}
                        </div>
                        {row.subDetail && (
                          <div className="text-[10px] text-slate-400 leading-tight mt-0.5 break-words">
                            {row.subDetail}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-0.5 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-semibold text-slate-900 whitespace-nowrap">
                        {row.rideAmount !== null && row.rideAmount > 0
                          ? fmtTableRupees(row.rideAmount)
                          : '–'}
                      </td>
                      <td className="py-2.5 px-0.5 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-semibold text-emerald-600 whitespace-nowrap">
                        {row.paidAmount !== null && row.paidAmount > 0
                          ? fmtTableRupees(row.paidAmount)
                          : '–'}
                      </td>
                      <td
                        className={`py-2.5 pl-1 pr-2.5 sm:pr-3 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-bold whitespace-nowrap ${
                          row.balanceAfter > 0 ? 'text-slate-900' : 'text-emerald-600'
                        }`}
                      >
                        {fmtTableRupees(row.balanceAfter)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 border-t border-slate-200">
                  {statement.paidInFullDate ? (
                    <td colSpan={5} className="py-3 px-3">
                      <div className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-700">
                        <span className="inline-flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>Paid in full on {fmtDayMonYear(statement.paidInFullDate)}</span>
                        </span>
                        <span className="font-mono tabular-nums">₹0</span>
                      </div>
                    </td>
                  ) : (
                    <td colSpan={5} className="py-3 px-3">
                      <div className="flex items-center justify-between gap-2 text-xs font-bold">
                        <span className="text-slate-700">
                          To get on {fmtDayMonYear(statement.lastDayISO)}
                        </span>
                        <span
                          className={`font-mono tabular-nums text-sm ${
                            statement.closingDue > 0 ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {fmtRupees(Math.max(0, statement.closingDue))}
                        </span>
                      </div>
                    </td>
                  )}
                </tr>
              </tfoot>
            </table>
          )}
        </div>

        {/* Owner-mode Pay button under the footer when something is due */}
        {isOwnerMode && onPay && overallDue > 0 && (
          <button
            type="button"
            onClick={onPay}
            className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition cursor-pointer active:scale-[0.99]"
          >
            <Wallet className="w-4 h-4" />
            <span>Pay {fmtRupees(overallDue)}</span>
          </button>
        )}

        {isOwnerMode && ownerBottomSlot}
      </section>

      {/* Privacy footer (driver mode only) */}
      {!isOwnerMode && (
        <footer className="pt-2 pb-4 flex items-center justify-center gap-1.5 text-xs text-slate-400">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>Only you and the owner can see your rides.</span>
        </footer>
      )}
    </>
  );

  const sheets = (
    <>
      {detailRide && (
        <RideDetailSheet
          ride={detailRide}
          onClose={() => setDetailRide(null)}
          onEdit={
            !isOwnerMode &&
            onEditRide &&
            detailRide.status === 'pending' &&
            isDateInDriverWindow(detailRide.rideDate, driverDaysBack)
              ? () => {
                  const target = detailRide;
                  setDetailRide(null);
                  onEditRide(target);
                }
              : undefined
          }
        />
      )}
      {detailPayment && (
        <PaymentDetailSheet payment={detailPayment} onClose={() => setDetailPayment(null)} />
      )}
      {toast.view}
    </>
  );

  if (isOwnerMode) {
    return (
      <div className="max-w-xl mx-auto space-y-4 pb-16">
        {content}
        {sheets}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans antialiased">
      <div
        className="max-w-xl mx-auto px-4 pt-4 pb-10 space-y-4"
        style={{ paddingTop: isTestingRole ? '1rem' : 'calc(1rem + env(safe-area-inset-top))' }}
      >
        {content}
      </div>
      {sheets}
    </div>
  );
};

export const DriverRidesApp: React.FC = () => {
  const { currentUser, realUserUid, realUserName, signOut, isTestingRole } = useAuth();
  const driverUid = realUserUid || currentUser?.uid || '';
  const driverName = realUserName || currentUser?.displayName || 'Driver';

  const { rides, transports, payments, driverDaysBack, loaded, error } = useDriverRides(
    driverUid,
    Boolean(driverUid)
  );
  const toast = useToast();

  const [screen, setScreen] = useState<'home' | 'add'>('home');
  const [editingRide, setEditingRide] = useState<Ride | null>(null);
  const [resetMonthKey, setResetMonthKey] = useState(0);

  if (screen === 'add' || editingRide) {
    return (
      <>
        <DriverAddRideScreen
          driverUid={driverUid}
          driverName={driverName}
          transports={transports}
          driverDaysBack={driverDaysBack}
          editRide={editingRide}
          onBack={() => {
            setEditingRide(null);
            setScreen('home');
          }}
          onSaved={() => {
            const wasEdit = Boolean(editingRide);
            setEditingRide(null);
            setResetMonthKey((k) => k + 1);
            setScreen('home');
            toast.show(wasEdit ? 'Ride updated' : 'Ride sent for OK');
          }}
        />
        {toast.view}
      </>
    );
  }

  return (
    <>
      <DriverStatementView
        mode="driver"
        driverName={driverName}
        rides={rides}
        payments={payments}
        loaded={loaded}
        error={error}
        isTestingRole={isTestingRole}
        driverDaysBack={driverDaysBack}
        onSignOut={signOut}
        onAddRide={() => {
          setEditingRide(null);
          setScreen('add');
        }}
        onEditRide={(ride) => {
          setEditingRide(ride);
          setScreen('home');
        }}
        resetMonthKey={resetMonthKey}
      />
      {toast.view}
    </>
  );
};

// ---------------------------------------------------------------------------
// Shared Form Cards (Transport details + Charge) reused by Driver & Owner
// ---------------------------------------------------------------------------

export const RideStopsCard: React.FC<{
  rows: StopRowDraft[];
  onChangeRows: React.Dispatch<React.SetStateAction<StopRowDraft[]>>;
  rowErrors: Record<string, StopRowError>;
  onClearRowError: (key: string, field: 'transport' | 'parcels') => void;
  transports: RideTransport[];
  actor: RidesActor;
}> = ({ rows, onChangeRows, rowErrors, onClearRowError, transports, actor }) => {
  const [addingForKey, setAddingForKey] = useState<string | null>(null);
  const [newTransportName, setNewTransportName] = useState('');
  const [addingTransportBusy, setAddingTransportBusy] = useState(false);
  const [newTransportError, setNewTransportError] = useState<string | null>(null);

  const selectedIds = useMemo(
    () => new Set(rows.map((r) => r.transportId).filter(Boolean)),
    [rows]
  );

  const totalTransports = rows.filter((r) => Boolean(r.transportId)).length;
  const totalParcels = rows.reduce((sum, r) => sum + (parseInt(r.parcels, 10) || 0), 0);

  const updateRow = (key: string, patch: Partial<StopRowDraft>) => {
    onChangeRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    if (patch.transportId !== undefined) onClearRowError(key, 'transport');
    if (patch.parcels !== undefined) onClearRowError(key, 'parcels');
  };

  const addStopRow = () => {
    onChangeRows((prev) => [...prev, { key: makeStopKey(), transportId: '', parcels: '' }]);
  };

  const removeStopRow = (key: string) => {
    if (rows.length <= 1) return;
    onChangeRows((prev) => prev.filter((r) => r.key !== key));
    if (addingForKey === key) {
      setAddingForKey(null);
      setNewTransportName('');
      setNewTransportError(null);
    }
  };

  const handleSaveNewTransport = async () => {
    if (!addingForKey) return;
    const trimmed = newTransportName.trim();
    if (!trimmed) {
      setNewTransportError('Enter transport name.');
      return;
    }
    setAddingTransportBusy(true);
    setNewTransportError(null);
    try {
      const { transport } = await createOrReuseRideTransport(trimmed, actor, transports);
      const usedElsewhere = rows.some(
        (r) => r.key !== addingForKey && r.transportId === transport.id
      );
      if (usedElsewhere) {
        setNewTransportError(`"${transport.name}" is already selected in another line.`);
        return;
      }
      updateRow(addingForKey, { transportId: transport.id });
      setAddingForKey(null);
      setNewTransportName('');
    } catch (err: any) {
      setNewTransportError(err?.message || 'Could not add transport.');
    } finally {
      setAddingTransportBusy(false);
    }
  };

  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
      <div className="flex items-center gap-2">
        <Truck className="w-4 h-4 text-slate-500" />
        <h2 className="text-sm font-bold text-slate-900">Transport details</h2>
      </div>

      <div className="space-y-3">
        {rows.map((row, idx) => {
          const err = rowErrors[row.key];
          const isAddingHere = addingForKey === row.key;

          return (
            <div key={row.key} className="space-y-2">
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  {idx === 0 && (
                    <div className="text-[11px] font-bold text-slate-500 mb-1">Transport</div>
                  )}
                  <select
                    value={row.transportId}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === ADD_NEW_TRANSPORT_VALUE) {
                        setAddingForKey(row.key);
                        setNewTransportName('');
                        setNewTransportError(null);
                        return;
                      }
                      updateRow(row.key, { transportId: val });
                    }}
                    aria-label={`Transport ${idx + 1}`}
                    className={`w-full min-h-[44px] px-3 py-2 bg-white border rounded-xl text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 ${
                      err?.transport ? 'border-rose-400 ring-1 ring-rose-300' : 'border-slate-200'
                    }`}
                  >
                    <option value="">Select transport…</option>
                    {transports.map((t) => {
                      const takenByOther = selectedIds.has(t.id) && row.transportId !== t.id;
                      return (
                        <option key={t.id} value={t.id} disabled={takenByOther}>
                          {t.name}
                          {takenByOther ? ' (added)' : ''}
                        </option>
                      );
                    })}
                    <option value={ADD_NEW_TRANSPORT_VALUE}>+ Add new transport</option>
                  </select>
                  {err?.transport && (
                    <p className="text-[11px] font-semibold text-rose-600 mt-1">{err.transport}</p>
                  )}
                </div>

                <div className="w-24 shrink-0">
                  {idx === 0 && (
                    <div className="text-[11px] font-bold text-slate-500 mb-1">Parcels</div>
                  )}
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={row.parcels}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
                      updateRow(row.key, { parcels: digits });
                    }}
                    placeholder="0"
                    aria-label={`Parcels for transport ${idx + 1}`}
                    className={`w-full min-h-[44px] px-3 py-2 bg-white border rounded-xl text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 ${
                      err?.parcels ? 'border-rose-400 ring-1 ring-rose-300' : 'border-slate-200'
                    }`}
                  />
                  {err?.parcels && (
                    <p className="text-[11px] font-semibold text-rose-600 mt-1">{err.parcels}</p>
                  )}
                </div>

                {rows.length > 1 && (
                  <div className={idx === 0 ? 'pt-5' : ''}>
                    <button
                      type="button"
                      onClick={() => removeStopRow(row.key)}
                      aria-label="Remove transport line"
                      className="min-h-[44px] min-w-[40px] rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center transition cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              {isAddingHere && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="text-[11px] font-bold text-slate-600">New transport name</div>
                  <input
                    type="text"
                    value={newTransportName}
                    onChange={(e) => {
                      setNewTransportName(e.target.value);
                      setNewTransportError(null);
                    }}
                    placeholder="e.g. Patel Roadlines"
                    autoFocus
                    className="w-full min-h-[42px] px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                  {newTransportError && (
                    <p className="text-[11px] font-semibold text-rose-600">{newTransportError}</p>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSaveNewTransport}
                      disabled={addingTransportBusy}
                      className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {addingTransportBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Add</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingForKey(null);
                        setNewTransportName('');
                        setNewTransportError(null);
                      }}
                      disabled={addingTransportBusy}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={addStopRow}
        className="w-full min-h-[44px] py-2.5 px-3 rounded-xl border border-dashed border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400 text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>Add another transport</span>
      </button>

      <div className="text-xs font-semibold text-slate-500 text-center">
        {totalTransports} {totalTransports === 1 ? 'transport' : 'transports'} · {totalParcels}{' '}
        {totalParcels === 1 ? 'parcel' : 'parcels'}
      </div>
    </section>
  );
};

export const RideChargeCard: React.FC<{
  charge: string;
  onChange: (val: string) => void;
  error?: string | null;
}> = ({ charge, onChange, error }) => (
  <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-2">
    <label className="block">
      <span className="block text-sm font-bold text-slate-900 mb-2">Charge for this ride</span>
      <div className="relative">
        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-slate-400 font-mono">
          ₹
        </span>
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={charge}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
            onChange(digits);
          }}
          placeholder="0"
          className={`w-full min-h-[48px] pl-9 pr-4 py-2.5 bg-white border rounded-xl text-lg font-bold font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 ${
            error ? 'border-rose-400 ring-1 ring-rose-300' : 'border-slate-200'
          }`}
        />
      </div>
      {error && <p className="text-[11px] font-semibold text-rose-600 mt-1.5">{error}</p>}
    </label>
  </section>
);

// ---------------------------------------------------------------------------
// Screen 2: Add / Edit Ride (Driver Only)
// ---------------------------------------------------------------------------

const DriverAddRideScreen: React.FC<{
  driverUid: string;
  driverName: string;
  transports: RideTransport[];
  driverDaysBack: RideDaysBack;
  editRide?: Ride | null;
  onBack: () => void;
  onSaved: () => void;
}> = ({ driverUid, driverName, transports, driverDaysBack, editRide, onBack, onSaved }) => {
  const { isTestingRole } = useAuth();
  useBackClose(true, onBack);

  const todayISO = istTodayISO();
  const dateOptions = useMemo(
    () => driverAllowedDateOptions(driverDaysBack),
    [driverDaysBack]
  );
  const cutoffISO = useMemo(
    () => driverWindowCutoffISO(driverDaysBack),
    [driverDaysBack]
  );

  const [rideDate, setRideDate] = useState<string>(() => editRide?.rideDate || todayISO);
  const [rows, setRows] = useState<StopRowDraft[]>(() =>
    editRide && editRide.stops.length > 0
      ? editRide.stops.map((s) => ({
          key: makeStopKey(),
          transportId: s.transportId,
          parcels: String(s.parcels),
        }))
      : [{ key: makeStopKey(), transportId: '', parcels: '' }]
  );
  const [charge, setCharge] = useState<string>(() =>
    editRide ? String(Math.round(editRide.charge || 0)) : ''
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isDateInDriverWindow(rideDate, driverDaysBack)) {
      setRideDate(todayISO);
    }
  }, [driverDaysBack, rideDate, todayISO]);

  // Validation errors keyed by field
  const [rowErrors, setRowErrors] = useState<Record<string, StopRowError>>({});
  const [dateError, setDateError] = useState<string | null>(null);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleSaveRide = async () => {
    const { stops, rowErrors: nextRowErrors, hasError: stopErr } = validateRideStopRows(
      rows,
      transports
    );
    let hasError = stopErr;

    let nextDateError: string | null = null;
    if (!isDateInDriverWindow(rideDate, driverDaysBack)) {
      nextDateError = `Choose a date from ${fmtDayMon(dateOptions[dateOptions.length - 1]?.iso)} to today.`;
      hasError = true;
    }

    const parsedCharge = parseInt(charge, 10);
    let nextChargeError: string | null = null;
    if (!charge || !Number.isFinite(parsedCharge) || parsedCharge <= 0) {
      nextChargeError = 'Enter ride charge more than ₹0.';
      hasError = true;
    }

    setRowErrors(nextRowErrors);
    setDateError(nextDateError);
    setChargeError(nextChargeError);
    setSubmitError(null);

    if (hasError) return;

    setSaving(true);
    try {
      if (editRide) {
        await updateDriverPendingRide(
          editRide.id,
          { rideDate, stops, charge: parsedCharge },
          driverDaysBack
        );
      } else {
        await createDriverRide(
          {
            driverUid,
            driverName,
            rideDate,
            stops,
            charge: parsedCharge,
            addedByUid: driverUid,
            addedByName: driverName,
          },
          driverDaysBack
        );
      }
      onSaved();
    } catch (err: any) {
      setSubmitError(err?.message || 'Could not save ride.');
    } finally {
      setSaving(false);
    }
  };

  const dateGridCls =
    dateOptions.length === 1
      ? 'grid grid-cols-1 gap-2.5'
      : dateOptions.length === 2
      ? 'grid grid-cols-2 gap-2.5'
      : dateOptions.length === 3
      ? 'grid grid-cols-2 sm:grid-cols-3 gap-2.5'
      : 'grid grid-cols-2 sm:grid-cols-4 gap-2.5';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans antialiased">
      <div
        className="max-w-xl mx-auto px-4 pt-4 pb-12 space-y-4"
        style={{ paddingTop: isTestingRole ? '1rem' : 'calc(1rem + env(safe-area-inset-top))' }}
      >
        {/* Header */}
        <header className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to My rides"
              className="min-h-[44px] min-w-[44px] -ml-1 rounded-xl text-slate-600 hover:bg-slate-100 flex items-center justify-center transition cursor-pointer shrink-0 active:scale-95"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-slate-900 leading-tight">
                {editRide ? 'Edit ride' : 'Add ride'}
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">{fmtDayMonYear(todayISO)}</p>
            </div>
          </div>
          <div className="w-10 h-10 rounded-full bg-slate-900 text-white font-bold text-xs flex items-center justify-center shrink-0">
            {getDriverInitials(driverName)}
          </div>
        </header>

        {/* Card 1: Ride Date */}
        <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-slate-500" />
            <h2 className="text-sm font-bold text-slate-900">Ride date</h2>
          </div>

          <div className={dateGridCls}>
            {dateOptions.map((opt) => {
              const active = rideDate === opt.iso;
              return (
                <button
                  key={opt.iso}
                  type="button"
                  onClick={() => {
                    setRideDate(opt.iso);
                    setDateError(null);
                    setSubmitError(null);
                  }}
                  className={`min-h-[56px] px-3 py-2.5 rounded-xl border text-left transition cursor-pointer active:scale-[0.98] ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.label}</div>
                  <div className={`text-xs mt-0.5 ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                    {opt.subLabel}
                  </div>
                </button>
              );
            })}
          </div>

          {dateError && <p className="text-[11px] font-semibold text-rose-600">{dateError}</p>}

          <div className="flex items-start gap-2 text-[11px] text-slate-500 leading-relaxed pt-0.5">
            <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
            <span>
              A ride from {fmtDayMon(cutoffISO)} or earlier can&apos;t be added here. Ask the owner to add it.
            </span>
          </div>
        </section>

        {/* Card 2: Transport details */}
        <RideStopsCard
          rows={rows}
          onChangeRows={(updater) => {
            setRows(updater);
            setSubmitError(null);
          }}
          rowErrors={rowErrors}
          onClearRowError={(key, field) => {
            setRowErrors((prev) => {
              if (!prev[key]) return prev;
              return { ...prev, [key]: { ...prev[key], [field]: undefined } };
            });
          }}
          transports={transports}
          actor={{ uid: driverUid, name: driverName }}
        />

        {/* Card 3: Charge for this ride */}
        <RideChargeCard
          charge={charge}
          onChange={(val) => {
            setCharge(val);
            setChargeError(null);
            setSubmitError(null);
          }}
          error={chargeError}
        />

        <ErrorBox message={submitError} />

        {/* Save Button */}
        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={handleSaveRide}
            disabled={saving}
            className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition cursor-pointer active:scale-[0.99] disabled:opacity-50"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Save ride</span>
          </button>
          <p className="text-center text-xs text-slate-500">
            Your ride goes to the owner for OK.
          </p>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Shared Detail Sheets (Ride & Payment)
// ---------------------------------------------------------------------------

export const RideDetailSheet: React.FC<{
  ride: Ride;
  onClose: () => void;
  onEdit?: () => void;
}> = ({
  ride,
  onClose,
  onEdit,
}) => {
  const stopCount = ride.stops.length;
  return (
    <Sheet
      open
      onClose={onClose}
      tone={
        ride.status === 'approved'
          ? 'emerald'
          : ride.status === 'rejected'
          ? 'rose'
          : 'amber'
      }
      icon={Truck}
      title={fmtDayMonYear(ride.rideDate)}
      subtitle={`${stopCount} ${stopCount === 1 ? 'transport' : 'transports'} · ${ride.totalParcels} ${
        ride.totalParcels === 1 ? 'parcel' : 'parcels'
      }`}
    >
      <div className="flex items-center justify-between bg-slate-50 rounded-xl border border-slate-200 px-3.5 py-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Ride charge
          </div>
          <div className="text-xl font-black text-slate-900 font-mono tabular-nums mt-0.5">
            {fmtRupees(ride.charge)}
          </div>
        </div>
        <span
          className={`px-2.5 py-1 rounded-full text-xs font-bold border ${
            ride.status === 'approved'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : ride.status === 'rejected'
              ? 'bg-rose-50 text-rose-700 border-rose-200'
              : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}
        >
          {ride.status === 'approved'
            ? 'Approved'
            : ride.status === 'rejected'
            ? 'Rejected'
            : 'Waiting for OK'}
        </span>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
        {ride.stops.map((s, idx) => (
          <div key={`${ride.id}-detail-stop-${idx}`} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-800">{s.transportName}</span>
            <span className="font-mono tabular-nums text-slate-600 shrink-0">
              {s.parcels} {s.parcels === 1 ? 'parcel' : 'parcels'}
            </span>
          </div>
        ))}
        <div className="px-3.5 py-2 bg-slate-50 text-[11px] font-semibold text-slate-500">
          {stopCount} {stopCount === 1 ? 'transport' : 'transports'} · {ride.totalParcels}{' '}
          {ride.totalParcels === 1 ? 'parcel' : 'parcels'}
        </div>
      </div>

      <div className="space-y-1.5 text-xs text-slate-600 pt-1">
        <div>
          Added by <b className="text-slate-900">{ride.addedByName || ride.driverName}</b> ·{' '}
          {fmtTimestampIST(ride.addedAt)}
        </div>
        {ride.editedAt && (
          <div>
            Edited · {fmtTimestampIST(ride.editedAt)}
          </div>
        )}
        {ride.status === 'approved' && (
          <div>
            Approved by <b className="text-slate-900">{ride.decidedByName || 'Owner'}</b> ·{' '}
            {fmtTimestampIST(ride.decidedAt)}
          </div>
        )}
        {ride.status === 'rejected' && (
          <div className="text-rose-700">
            Rejected by <b>{ride.decidedByName || 'Owner'}</b> · {fmtTimestampIST(ride.decidedAt)}
          </div>
        )}
      </div>

      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          className="w-full min-h-[46px] py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition cursor-pointer active:scale-[0.99]"
        >
          <Pencil className="w-4 h-4" />
          <span>Edit ride</span>
        </button>
      )}
    </Sheet>
  );
};

export const PaymentDetailSheet: React.FC<{
  payment: DriverPayment;
  onClose: () => void;
}> = ({ payment, onClose }) => {
  return (
    <Sheet
      open
      onClose={onClose}
      tone="emerald"
      icon={Wallet}
      title={
        payment.type === 'advance'
          ? 'Advance'
          : `Payment for ${fmtMonthLong(payment.month)}`
      }
      subtitle={fmtDayMonYear(payment.date)}
    >
      <div className="bg-emerald-50 rounded-xl border border-emerald-200 px-3.5 py-3">
        <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
          Amount paid
        </div>
        <div className="text-xl font-black text-emerald-700 font-mono tabular-nums mt-0.5">
          {fmtRupees(payment.amount)}
        </div>
      </div>

      <div className="space-y-2 text-xs text-slate-600 pt-1">
        <div>
          Given by <b className="text-slate-900">{payment.createdByName || 'Owner'}</b> ·{' '}
          <b className="text-slate-900">{paymentModeLabel(payment.mode)}</b>
        </div>
        {payment.type === 'advance' && (
          <div className="text-emerald-700 font-semibold">
            Taken off {fmtMonthLong(payment.month)}&apos;s pay
          </div>
        )}
        {payment.note && (
          <div className="bg-slate-50 rounded-xl border border-slate-200 px-3 py-2 text-slate-700">
            {payment.note}
          </div>
        )}
      </div>
    </Sheet>
  );
};
