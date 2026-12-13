import React from 'react';
import { ChevronRight } from 'lucide-react';
import {
  formatUnifiedPartyBalance,
  PARTY_ROLE_LABELS,
  PartyRole,
  UnifiedParty,
} from './partyDirectory';

const ROLE_TAG_CLS: Record<PartyRole, string> = {
  customer: 'bg-purple-50 text-purple-700 border-purple-200',
  supplier: 'bg-sky-50 text-sky-700 border-sky-200',
  driver: 'bg-teal-50 text-teal-700 border-teal-200',
  staff: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

const BALANCE_TONE_CLS: Record<'rose' | 'amber' | 'emerald', string> = {
  rose: 'text-rose-600',
  amber: 'text-amber-700',
  emerald: 'text-emerald-700',
};

export interface UnifiedPartyOptionRowProps {
  party: UnifiedParty;
  formatMoney: (n: number) => string;
  hoverTone?: 'purple' | 'sky';
  onSelect: (party: UnifiedParty) => void;
  onOpenParty?: (party: UnifiedParty) => void;
  preventBlurOnMouseDown?: boolean;
}

export const UnifiedPartyOptionRow: React.FC<UnifiedPartyOptionRowProps> = ({
  party,
  formatMoney,
  hoverTone = 'purple',
  onSelect,
  onOpenParty,
  preventBlurOnMouseDown = false,
}) => {
  const badge = formatUnifiedPartyBalance(party, formatMoney);
  const sub = [party.city || party.address, party.phone].filter(Boolean).join(' · ');
  const hoverCls = hoverTone === 'sky' ? 'hover:bg-sky-50/70' : 'hover:bg-purple-50/70';

  const rowContent = (
    <>
      <div className="min-w-0 flex-1">
        <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">{party.name}</div>
        <div className="flex flex-wrap items-center gap-1 mt-0.5">
          {party.roles.map((r) => (
            <span
              key={r}
              className={`inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded-md border leading-none ${ROLE_TAG_CLS[r]}`}
            >
              {PARTY_ROLE_LABELS[r]}
            </span>
          ))}
        </div>
        {sub && <div className="text-[11px] text-slate-500 truncate mt-0.5">{sub}</div>}
      </div>
      {badge && (
        <div className="shrink-0 text-right">
          <span
            className={`text-[11px] sm:text-xs font-bold tabular-nums whitespace-nowrap ${BALANCE_TONE_CLS[badge.tone]}`}
          >
            {badge.text}
          </span>
        </div>
      )}
    </>
  );

  if (onOpenParty && party.roles.length >= 2) {
    return (
      <div className="flex items-stretch">
        <button
          type="button"
          onMouseDown={preventBlurOnMouseDown ? (e) => e.preventDefault() : undefined}
          onClick={() => onSelect(party)}
          className={`min-w-0 flex-1 px-3.5 py-2.5 text-left ${hoverCls} flex items-center justify-between gap-2 cursor-pointer transition`}
        >
          {rowContent}
        </button>
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onOpenParty(party);
          }}
          title="Open party account"
          aria-label={`Open ${party.name} party account`}
          className="shrink-0 px-2.5 flex items-center justify-center border-l border-slate-100 text-slate-400 hover:text-indigo-700 hover:bg-indigo-50/70 transition cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onMouseDown={preventBlurOnMouseDown ? (e) => e.preventDefault() : undefined}
      onClick={() => onSelect(party)}
      className={`w-full px-3.5 py-2.5 text-left ${hoverCls} flex items-center justify-between gap-2 cursor-pointer transition`}
    >
      {rowContent}
    </button>
  );
};
