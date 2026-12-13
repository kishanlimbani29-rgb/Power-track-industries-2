import React, { createContext, useContext } from 'react';
import type { PartyRole } from '../components/trade/partyDirectory';

export interface PartyNavigationTarget {
  role: PartyRole;
  accountId: string;
  navKey: string;
  name: string;
  nonce: number;
}

export interface PartyNavigationContextValue {
  pendingTarget: PartyNavigationTarget | null;
  openPartyAccount: (target: Omit<PartyNavigationTarget, 'nonce'>) => boolean;
  canOpenRole: (role: PartyRole) => boolean;
  clearPendingTarget: () => void;
}

const defaultValue: PartyNavigationContextValue = {
  pendingTarget: null,
  openPartyAccount: () => false,
  canOpenRole: () => false,
  clearPendingTarget: () => {},
};

const PartyNavigationContext = createContext<PartyNavigationContextValue>(defaultValue);

export const PartyNavigationProvider: React.FC<{
  value: PartyNavigationContextValue;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <PartyNavigationContext.Provider value={value}>{children}</PartyNavigationContext.Provider>
);

export const usePartyNavigation = () => useContext(PartyNavigationContext);
