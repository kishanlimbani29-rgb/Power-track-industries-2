import { useEffect, useState } from 'react';
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '../firebase/config';
import type { StaffEntry, StaffMember } from '../components/StaffView';

export interface StaffDirectoryState {
  staff: StaffMember[];
  entries: StaffEntry[];
  staffLoaded: boolean;
  entriesLoaded: boolean;
}

const EMPTY_STAFF_STATE: StaffDirectoryState = {
  staff: [],
  entries: [],
  staffLoaded: true,
  entriesLoaded: true,
};

const staffStore = {
  state: { staff: [], entries: [], staffLoaded: false, entriesLoaded: false } as StaffDirectoryState,
  listeners: new Set<() => void>(),
  staffUsers: 0,
  entriesUsers: 0,
  staffUnsub: null as (() => void) | null,
  entriesUnsub: null as (() => void) | null,
};

const emitStaff = () => staffStore.listeners.forEach((fn) => fn());

function retainStaffList() {
  staffStore.staffUsers += 1;
  if (staffStore.staffUnsub) return;
  staffStore.staffUnsub = onSnapshot(
    query(collection(db, 'staff'), orderBy('nameKey')),
    (snap) => {
      const list: StaffMember[] = [];
      snap.forEach((d) => list.push({ ...(d.data() as StaffMember), id: d.id }));
      staffStore.state = { ...staffStore.state, staff: list, staffLoaded: true };
      emitStaff();
    },
    (err) => {
      console.warn('Staff directory listener error:', err?.message || err);
      staffStore.state = { ...staffStore.state, staffLoaded: true };
      emitStaff();
    }
  );
}

function releaseStaffList() {
  staffStore.staffUsers = Math.max(0, staffStore.staffUsers - 1);
  if (staffStore.staffUsers > 0) return;
  if (staffStore.staffUnsub) {
    staffStore.staffUnsub();
    staffStore.staffUnsub = null;
  }
  staffStore.state = { ...staffStore.state, staff: [], staffLoaded: false };
}

function retainStaffEntries() {
  staffStore.entriesUsers += 1;
  if (staffStore.entriesUnsub) return;
  staffStore.entriesUnsub = onSnapshot(
    query(collection(db, 'staff_entries'), orderBy('date')),
    (snap) => {
      const list: StaffEntry[] = [];
      snap.forEach((d) => list.push({ ...(d.data() as StaffEntry), id: d.id }));
      staffStore.state = { ...staffStore.state, entries: list, entriesLoaded: true };
      emitStaff();
    },
    (err) => {
      console.warn('Staff entries directory listener error:', err?.message || err);
      staffStore.state = { ...staffStore.state, entriesLoaded: true };
      emitStaff();
    }
  );
}

function releaseStaffEntries() {
  staffStore.entriesUsers = Math.max(0, staffStore.entriesUsers - 1);
  if (staffStore.entriesUsers > 0) return;
  if (staffStore.entriesUnsub) {
    staffStore.entriesUnsub();
    staffStore.entriesUnsub = null;
  }
  staffStore.state = { ...staffStore.state, entries: [], entriesLoaded: false };
}

export function computeStaffToPay(entries: StaffEntry[]): number {
  let totalSalary = 0;
  let totalPaid = 0;
  for (const e of entries) {
    if (e.kind === 'salary' || e.kind === 'work') totalSalary += e.amount || 0;
    else totalPaid += e.amount || 0;
  }
  return Math.round(totalSalary - totalPaid);
}

export function useStaffDirectory(canViewStaff: boolean, canViewSalary: boolean): StaffDirectoryState {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!canViewStaff) return;
    const listener = () => setTick((t) => t + 1);
    staffStore.listeners.add(listener);
    retainStaffList();
    if (canViewSalary) retainStaffEntries();
    listener();
    return () => {
      staffStore.listeners.delete(listener);
      releaseStaffList();
      if (canViewSalary) releaseStaffEntries();
    };
  }, [canViewStaff, canViewSalary]);

  if (!canViewStaff) return EMPTY_STAFF_STATE;
  return {
    staff: staffStore.state.staff,
    entries: canViewSalary ? staffStore.state.entries : [],
    staffLoaded: staffStore.state.staffLoaded,
    entriesLoaded: canViewSalary ? staffStore.state.entriesLoaded : true,
  };
}
