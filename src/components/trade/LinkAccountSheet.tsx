import React, { useMemo, useState } from 'react';
import { ChevronRight, Link2, Loader2, Search } from 'lucide-react';
import {
  NameConflict,
  PARTY_ROLE_LABELS,
  PartyDirectoryAccount,
  PartyLink,
  PartyLinkMember,
  PartyRole,
  matchesLinkMember,
  personNameKey,
  toPartyLinkMember,
} from './partyDirectory';
import { ErrorBox, Sheet, inputCls } from './TradeUI';
import { usePartyNavigation } from '../../context/PartyNavigationContext';

const ROLE_TAG_CLS: Record<PartyRole, string> = {
  customer: 'bg-purple-50 text-purple-700 border-purple-200',
  supplier: 'bg-sky-50 text-sky-700 border-sky-200',
  driver: 'bg-teal-50 text-teal-700 border-teal-200',
  staff: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

export const DuplicateNameDot: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    title="Duplicate name"
    aria-label="Duplicate name"
    className={`inline-block w-2 h-2 rounded-full bg-amber-500 shrink-0 ${className}`}
  />
);

export const NameConflictBox: React.FC<{
  conflict: NameConflict | null;
  onBeforeOpen?: () => void;
}> = ({ conflict, onBeforeOpen }) => {
  const { canOpenRole, openPartyAccount } = usePartyNavigation();
  if (!conflict) return null;
  const canOpen = canOpenRole(conflict.role);

  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 space-y-2">
      <div className="text-xs font-semibold text-rose-700">{conflict.message}</div>
      {canOpen && (
        <button
          type="button"
          onClick={() => {
            onBeforeOpen?.();
            openPartyAccount({
              role: conflict.role,
              accountId: conflict.accountId,
              navKey: conflict.navKey,
              name: conflict.name,
            });
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 text-xs font-bold cursor-pointer transition active:scale-95"
        >
          <span>Open {conflict.name}</span>
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        </button>
      )}
    </div>
  );
};

export interface LinkAccountSheetProps {
  title: string;
  source: PartyLinkMember;
  allowedRoles: PartyRole[];
  allAccounts: PartyDirectoryAccount[];
  links: PartyLink[];
  tone?: 'indigo' | 'sky';
  onLink: (target: PartyLinkMember) => Promise<void>;
  onClose: () => void;
}

export const LinkAccountSheet: React.FC<LinkAccountSheetProps> = ({
  title,
  source,
  allowedRoles,
  allAccounts,
  links,
  tone = 'indigo',
  onLink,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sourceLink = useMemo(
    () => links.find((l) => l.members.some((m) => matchesLinkMember(m, source))) || null,
    [links, source]
  );

  const sourceGroupRoles = useMemo(() => {
    const set = new Set<PartyRole>([source.role]);
    if (sourceLink) sourceLink.members.forEach((m) => set.add(m.role));
    return set;
  }, [source.role, sourceLink]);

  const candidates = useMemo(() => {
    const allowedSet = new Set<PartyRole>(allowedRoles);
    const qNorm = personNameKey(query);
    const qLower = query.trim().toLowerCase();

    return allAccounts
      .filter((acc) => {
        if (!allowedSet.has(acc.role)) return false;
        if (sourceGroupRoles.has(acc.role)) return false;
        if (sourceLink && acc.linkId === sourceLink.id) return false;
        // Skip accounts already linked to another member with a conflicting role
        if (acc.linkId) {
          const targetLink = links.find((l) => l.id === acc.linkId);
          if (targetLink && targetLink.members.some((m) => sourceGroupRoles.has(m.role))) {
            return false;
          }
        }
        if (qLower) {
          return (
            acc.nameKey.includes(qNorm) ||
            acc.phone.toLowerCase().includes(qLower) ||
            PARTY_ROLE_LABELS[acc.role].toLowerCase().includes(qLower)
          );
        }
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [allAccounts, allowedRoles, sourceGroupRoles, sourceLink, links, query]);

  const showRoleTags = allowedRoles.length > 1;

  const handleSelect = async (acc: PartyDirectoryAccount) => {
    if (busyKey) return;
    const key = `${acc.role}:${acc.accountId}`;
    setBusyKey(key);
    setError(null);
    try {
      await onLink(toPartyLinkMember(acc));
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not link accounts.');
      setBusyKey(null);
    }
  };

  return (
    <Sheet open onClose={onClose} tone={tone} icon={Link2} title={title}>
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          className={`${inputCls} pl-9`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search…"
          autoFocus
        />
      </div>

      <ErrorBox message={error} />

      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-[50vh] overflow-y-auto bg-white">
        {candidates.length === 0 ? (
          <div className="p-5 text-center text-xs text-slate-400">No matching accounts.</div>
        ) : (
          candidates.map((acc) => {
            const key = `${acc.role}:${acc.accountId}`;
            const isBusy = busyKey === key;
            return (
              <button
                key={key}
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => handleSelect(acc)}
                className="w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2.5 hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer disabled:opacity-60"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-900 break-words leading-snug">
                    {acc.name}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                    {showRoleTags && (
                      <span
                        className={`inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded-md border leading-none ${ROLE_TAG_CLS[acc.role]}`}
                      >
                        {PARTY_ROLE_LABELS[acc.role]}
                      </span>
                    )}
                    {acc.phone && (
                      <span className="text-[11px] text-slate-500">{acc.phone}</span>
                    )}
                  </div>
                </div>
                {isBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 shrink-0" />
                ) : (
                  <Link2 className="w-4 h-4 text-slate-400 shrink-0" />
                )}
              </button>
            );
          })
        )}
      </div>
    </Sheet>
  );
};
