import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, FileText } from 'lucide-react';
import { todayISODate } from '../../utils/tradeMath';
import {
  defaultStatementRange,
  formatDmyShort,
  StatementDateRange,
  statementQuickRanges,
} from '../../utils/tradeDocuments';
import { PrimaryButton, Sheet, Tone } from './TradeUI';

interface ShareStatementSheetProps {
  open: boolean;
  onClose: () => void;
  tone: Tone;
  entryDates: (string | undefined | null)[];
  /** Optional custom sheet title (defaults to "Share statement"). */
  title?: string;
  busy?: boolean;
  onShare: (range: StatementDateRange) => void;
}

export const ShareStatementSheet: React.FC<ShareStatementSheetProps> = ({
  open,
  onClose,
  tone,
  entryDates,
  title = 'Share statement',
  busy = false,
  onShare,
}) => {
  const [from, setFrom] = useState(() => defaultStatementRange(todayISODate()).from);
  const [to, setTo] = useState(() => todayISODate());

  useEffect(() => {
    if (!open) return;
    const def = defaultStatementRange(todayISODate());
    setFrom(def.from);
    setTo(def.to);
  }, [open]);

  const presets = useMemo(
    () => statementQuickRanges(todayISODate(), entryDates),
    [entryDates, open]
  );

  const invalid = Boolean(from && to && from > to);

  const openPicker = (e: React.MouseEvent<HTMLInputElement>) => {
    try {
      (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
    } catch {
      /* browser handles click natively */
    }
  };

  const handleSubmit = () => {
    if (!from || !to || from > to || busy) return;
    onShare({ from, to });
  };

  const isSameRange = (a: StatementDateRange) => a.from === from && a.to === to;

  const quickButtons: { label: string; range: StatementDateRange }[] = [
    { label: 'This month', range: presets.thisMonth },
    { label: 'Last month', range: presets.lastMonth },
    { label: 'This year', range: presets.thisYear },
    { label: 'All', range: presets.all },
  ];

  const activeChipCls =
    tone === 'sky'
      ? 'bg-sky-50 border-sky-300 text-sky-700'
      : 'bg-indigo-50 border-indigo-300 text-indigo-700';

  return (
    <Sheet
      open={open}
      onClose={busy ? () => {} : onClose}
      tone={tone}
      icon={FileText}
      title={title}
      footer={
        <PrimaryButton tone={tone} busy={busy} onClick={handleSubmit}>
          {busy ? 'Creating PDF…' : 'Share PDF'}
        </PrimaryButton>
      }
    >
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[11px] font-bold text-slate-600 mb-1">From</span>
            <div
              className={`relative flex items-center justify-between w-full px-3 py-2.5 bg-white border rounded-xl text-sm font-semibold text-slate-800 ${
                invalid ? 'border-rose-400' : 'border-slate-200'
              }`}
            >
              <span>{formatDmyShort(from)}</span>
              <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="date"
                aria-label="From"
                value={from}
                onClick={openPicker}
                onChange={(e) => {
                  if (e.target.value) setFrom(e.target.value);
                }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          </label>

          <label className="block">
            <span className="block text-[11px] font-bold text-slate-600 mb-1">To</span>
            <div
              className={`relative flex items-center justify-between w-full px-3 py-2.5 bg-white border rounded-xl text-sm font-semibold text-slate-800 ${
                invalid ? 'border-rose-400' : 'border-slate-200'
              }`}
            >
              <span>{formatDmyShort(to)}</span>
              <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="date"
                aria-label="To"
                value={to}
                onClick={openPicker}
                onChange={(e) => {
                  if (e.target.value) setTo(e.target.value);
                }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          </label>
        </div>

        {invalid && (
          <p role="alert" className="text-xs font-semibold text-rose-600">
            From date must be before To date
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5">
        {quickButtons.map((btn) => (
          <button
            key={btn.label}
            type="button"
            onClick={() => {
              setFrom(btn.range.from);
              setTo(btn.range.to);
            }}
            className={`px-2.5 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer active:scale-95 ${
              isSameRange(btn.range)
                ? activeChipCls
                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            {btn.label}
          </button>
        ))}
      </div>
    </Sheet>
  );
};
