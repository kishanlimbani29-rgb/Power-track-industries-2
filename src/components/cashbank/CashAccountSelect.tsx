// Small dropdown used inside payment screens: "which Cash & Bank account does this money go through?"
// Shows nothing unless the user has the Cash & Bank permission and at least one matching account exists.
// value '' = do not add to Cash & Bank.

import React, { useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useCashBank } from '../../hooks/useCashBank';

export const CashAccountSelect: React.FC<{
  /** payment mode in the host screen: 'cash' uses cash accounts, anything else uses bank accounts */
  mode: string;
  value: string;
  onChange: (accountId: string) => void;
  label: string;
}> = ({ mode, value, onChange, label }) => {
  const { permissions } = useAuth();
  const enabled = Boolean(permissions.canManageCashBank);
  const { accounts } = useCashBank(enabled);
  const matching = accounts.filter((a) => (mode === 'cash' ? a.type === 'cash' : a.type !== 'cash'));
  const firstId = matching[0]?.id || '';

  // Pick the first matching account whenever the mode (or the account list) changes
  useEffect(() => {
    onChange(firstId);
  }, [mode, firstId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!enabled || matching.length === 0) return null;
  return (
    <label className="block">
      <span className="block text-[11px] font-bold text-slate-600 mb-1">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-800"
      >
        {matching.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
        <option value="">Do not add to Cash &amp; Bank</option>
      </select>
    </label>
  );
};
