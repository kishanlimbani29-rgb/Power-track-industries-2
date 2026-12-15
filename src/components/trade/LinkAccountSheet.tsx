import React, { useMemo, useState } from 'react';
import { ChevronRight, Link2, Loader2, Plus, Search } from 'lucide-react';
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

const CREATE_BTN_CLS: Record<PartyRole, string> = {
  customer: 'bg-purple-600 hover:bg-purple-700 text-white',
  supplier: 'bg-sky-600 hover:bg-sky-700 text-white',
  driver: 'bg-teal-600 hover:bg-teal-700 text-white',
  staff: 'bg-indigo-600 hover:bg-indigo-700 text-white',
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

export interface LinkCreateAction {
  role: PartyRole;
  label: string;
  onCreateAndLink: () => Promise<void>;
}

export interface LinkAccountSheetProps {
  title: string;
  source: PartyLinkMember;
  allowedRoles: PartyRole[];
  allAccounts: PartyDirectoryAccount[];
  links: PartyLink[];
  tone?: 'indigo' | 'sky';
  createActions?: LinkCreateAction[];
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
  createActions = [],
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

  const sourceNameKey = useMemo(() => personNameKey(source.name), [source.name]);

  const allCandidates = useMemo(() => {
    const allowedSet = new Set<PartyRole>(allowedRoles);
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
        return true;
      })
      .sort((a, b) => {
        const aExact = a.nameKey === sourceNameKey ? 0 : 1;
        const bExact = b.nameKey === sourceNameKey ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        return a.name.localeCompare(b.name);
      });
  }, [allAccounts, allowedRoles, sourceGroupRoles, sourceLink, links, sourceNameKey]);

  const candidates = useMemo(() => {
    const qNorm = personNameKey(query);
    const qLower = query.trim().toLowerCase();
    if (!qLower) return allCandidates;
    return allCandidates.filter(
      (acc) =>
        acc.nameKey.includes(qNorm) ||
        acc.phone.toLowerCase().includes(qLower) ||
        PARTY_ROLE_LABELS[acc.role].toLowerCase().includes(qLower)
    );
  }, [allCandidates, query]);

  // Only offer creating a brand-new role account if no account with that role + exact name already exists
  const visibleCreateActions = useMemo(
    () =>
      createActions.filter(
        (act) =>
          !sourceGroupRoles.has(act.role) &&
          !allAccounts.some((acc) => acc.role === act.role && acc.nameKey === sourceNameKey)
      ),
    [createActions, sourceGroupRoles, allAccounts, sourceNameKey]
  );

  const showRoleTags = allowedRoles.length > 1;
  const showExistingSection = allCandidates.length > 0 || visibleCreateActions.length === 0;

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

  const handleCreate = async (act: LinkCreateAction) => {
    if (busyKey) return;
    const key = `create:${act.role}`;
    setBusyKey(key);
    setError(null);
    try {
      await act.onCreateAndLink();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not create and link account.');
      setBusyKey(null);
    }
  };

  return (
    <Sheet open onClose={busyKey ? () => {} : onClose} tone={tone} icon={Link2} title={title}>
      {visibleCreateActions.length > 0 && (
        <div className="space-y-2">
          {visibleCreateActions.map((act) => {
            const key = `create:${act.role}`;
            const isBusy = busyKey === key;
            return (
              <button
                key={key}
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => handleCreate(act)}
                className={`w-full min-h-[46px] px-4 py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition cursor-pointer active:scale-[0.99] disabled:opacity-60 ${CREATE_BTN_CLS[act.role]}`}
              >
                {isBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <Plus className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">{act.label}</span>
              </button>
            );
          })}
        </div>
      )}

      <ErrorBox message={error} />

      {showExistingSection && (
        <>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              className={`${inputCls} pl-9`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search…"
              autoFocus={visibleCreateActions.length === 0}
            />
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-[45vh] overflow-y-auto bg-white">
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
        </>
      )}
    </Sheet>
  );
};
