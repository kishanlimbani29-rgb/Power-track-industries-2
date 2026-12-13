import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, Loader2, MessageCircle, Wallet } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { mirrorPaymentToCashBank, useCashBank } from '../../hooks/useCashBank';
import { recordDriverPayment } from '../../hooks/useRides';
import { DriverPayment, DriverPaymentMode, Ride } from '../../types/inventory';
import {
  buildDriverStatement,
  buildDriverWhatsAppUrl,
  driverStatementPdf,
  fmtDayMonYear,
  fmtMonthLongYear,
  fmtRupees,
  istTodayISO,
} from '../../utils/ridesUtils';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { ErrorBox, Field, PrimaryButton, Sheet, inputCls } from '../trade/TradeUI';

export interface DriverRowSummary {
  uid: string;
  name: string;
  ridesThisMonth: number;
  due: number;
  rides: Ride[];
  payments: DriverPayment[];
}

const PAY_MODES: { id: DriverPaymentMode; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: 'bank', label: 'Bank' },
];

export const PayDriverSheet: React.FC<{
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
  const matchingAccounts = cashBank.accounts.filter((a) =>
    mode === 'cash' ? a.type === 'cash' : a.type !== 'cash'
  );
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
