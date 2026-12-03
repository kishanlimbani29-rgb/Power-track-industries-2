// Live Firestore hooks and mutations for the Rides feature.
// - Owner/managers with canManageRides share ONE store across Sidebar badge and OwnerRidesView.
// - Drivers query ONLY where('driverUid', '==', uid) and sort in memory (no composite indexes).

import { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import {
  DriverPayment,
  DriverPaymentMode,
  DriverPaymentType,
  Ride,
  RideStop,
  RideTransport,
} from '../types/inventory';
import {
  computeDriverDue,
  istMidnightTimestamp,
  istTodayISO,
  istYesterdayISO,
  tsToMillis,
} from '../utils/ridesUtils';

export interface RidesActor {
  uid: string;
  name: string;
}

const assertOnline = () => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('No internet connection — nothing was saved. Please try again.');
  }
};

const friendlyRidesError = (err: any, fallback: string): string => {
  const msg = String(err?.message || err || '');
  if (/offline|network|unavailable/i.test(msg)) {
    return 'No internet connection — nothing was saved. Please try again.';
  }
  if (/permission|insufficient/i.test(msg)) {
    return "You don't have access to save this yet. Make sure the latest Firestore rules are deployed.";
  }
  return msg || fallback;
};

// ---------------------------------------------------------------------------
// Shared Owner Store (reused by Sidebar badge and OwnerRidesView)
// ---------------------------------------------------------------------------

export interface OwnerRidesState {
  rides: Ride[];
  transports: RideTransport[];
  payments: DriverPayment[];
  loaded: boolean;
  error: string | null;
}

const EMPTY_OWNER_STATE: OwnerRidesState = {
  rides: [],
  transports: [],
  payments: [],
  loaded: true,
  error: null,
};

const ownerStore = {
  state: {
    rides: [],
    transports: [],
    payments: [],
    loaded: false,
    error: null,
  } as OwnerRidesState,
  listeners: new Set<() => void>(),
  users: 0,
  unsubs: [] as (() => void)[],
  ridesLoaded: false,
  paymentsLoaded: false,
};

const emitOwner = () => ownerStore.listeners.forEach((fn) => fn());

function retainOwnerRides() {
  ownerStore.users += 1;
  if (ownerStore.unsubs.length > 0) return;

  ownerStore.ridesLoaded = false;
  ownerStore.paymentsLoaded = false;

  const handleErr = (label: string) => (err: any) => {
    console.warn(`Rides (${label}) listener error:`, err?.message || err);
    const blocked = /permission|insufficient/i.test(err?.message || '');
    ownerStore.state = {
      ...ownerStore.state,
      loaded: true,
      error: blocked
        ? "Rides can't load yet: the database rules for rides aren't live yet."
        : friendlyRidesError(err, `Could not load ${label}.`),
    };
    emitOwner();
  };

  const u1 = onSnapshot(
    collection(db, 'rides'),
    (snap) => {
      const rides: Ride[] = [];
      snap.forEach((d) => rides.push({ ...(d.data() as Omit<Ride, 'id'>), id: d.id }));
      rides.sort((a, b) => b.rideDate.localeCompare(a.rideDate) || tsToMillis(b.addedAt) - tsToMillis(a.addedAt));
      ownerStore.ridesLoaded = true;
      ownerStore.state = {
        ...ownerStore.state,
        rides,
        loaded: ownerStore.ridesLoaded && ownerStore.paymentsLoaded,
        error: null,
      };
      emitOwner();
    },
    handleErr('rides')
  );

  const u2 = onSnapshot(
    collection(db, 'ride_transports'),
    (snap) => {
      const transports: RideTransport[] = [];
      snap.forEach((d) => transports.push({ ...(d.data() as Omit<RideTransport, 'id'>), id: d.id }));
      transports.sort((a, b) => a.name.localeCompare(b.name));
      ownerStore.state = { ...ownerStore.state, transports };
      emitOwner();
    },
    (err) => console.warn('ride_transports listener error:', err?.message || err)
  );

  const u3 = onSnapshot(
    collection(db, 'driver_payments'),
    (snap) => {
      const payments: DriverPayment[] = [];
      snap.forEach((d) => payments.push({ ...(d.data() as Omit<DriverPayment, 'id'>), id: d.id }));
      payments.sort((a, b) => b.date.localeCompare(a.date) || tsToMillis(b.createdAt) - tsToMillis(a.createdAt));
      ownerStore.paymentsLoaded = true;
      ownerStore.state = {
        ...ownerStore.state,
        payments,
        loaded: ownerStore.ridesLoaded && ownerStore.paymentsLoaded,
        error: null,
      };
      emitOwner();
    },
    handleErr('driver payments')
  );

  ownerStore.unsubs = [u1, u2, u3];
}

function releaseOwnerRides() {
  ownerStore.users = Math.max(0, ownerStore.users - 1);
  if (ownerStore.users > 0) return;
  ownerStore.unsubs.forEach((u) => u());
  ownerStore.unsubs = [];
  ownerStore.ridesLoaded = false;
  ownerStore.paymentsLoaded = false;
  ownerStore.state = {
    rides: [],
    transports: [],
    payments: [],
    loaded: false,
    error: null,
  };
}

export function useOwnerRides(enabled: boolean): OwnerRidesState {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const listener = () => setTick((t) => t + 1);
    ownerStore.listeners.add(listener);
    retainOwnerRides();
    listener();
    return () => {
      ownerStore.listeners.delete(listener);
      releaseOwnerRides();
    };
  }, [enabled]);
  return enabled ? ownerStore.state : EMPTY_OWNER_STATE;
}

/** Total amount due across all drivers (for the Sidebar rose badge). */
export function useTotalDriverDue(enabled: boolean): number {
  const { rides, payments } = useOwnerRides(enabled);
  return useMemo(() => {
    if (!enabled) return 0;
    // Group per driver and sum positive balances (and total net if all positive)
    const uids = new Set<string>();
    rides.forEach((r) => uids.add(r.driverUid));
    payments.forEach((p) => uids.add(p.driverUid));
    let total = 0;
    uids.forEach((uid) => {
      const due = computeDriverDue(
        rides.filter((r) => r.driverUid === uid),
        payments.filter((p) => p.driverUid === uid)
      );
      if (due > 0) total += due;
    });
    return Math.round(total);
  }, [enabled, rides, payments]);
}

// ---------------------------------------------------------------------------
// Driver Hook (strictly filtered by driverUid == uid, sorted in memory)
// ---------------------------------------------------------------------------

export interface DriverRidesState {
  rides: Ride[];
  transports: RideTransport[];
  payments: DriverPayment[];
  loaded: boolean;
  error: string | null;
}

export function useDriverRides(driverUid: string | null | undefined, enabled: boolean): DriverRidesState {
  const [rides, setRides] = useState<Ride[]>([]);
  const [transports, setTransports] = useState<RideTransport[]>([]);
  const [payments, setPayments] = useState<DriverPayment[]>([]);
  const [ridesLoaded, setRidesLoaded] = useState(false);
  const [paymentsLoaded, setPaymentsLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !driverUid) {
      setRides([]);
      setPayments([]);
      setTransports([]);
      setRidesLoaded(true);
      setPaymentsLoaded(true);
      setError(null);
      return;
    }

    setRidesLoaded(false);
    setPaymentsLoaded(false);
    setError(null);

    const uRides = onSnapshot(
      query(collection(db, 'rides'), where('driverUid', '==', driverUid)),
      (snap) => {
        const list: Ride[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as Omit<Ride, 'id'>), id: d.id }));
        list.sort((a, b) => b.rideDate.localeCompare(a.rideDate) || tsToMillis(b.addedAt) - tsToMillis(a.addedAt));
        setRides(list);
        setRidesLoaded(true);
        setError(null);
      },
      (err) => {
        console.warn('Driver rides listener error:', err?.message || err);
        setRidesLoaded(true);
        setError(friendlyRidesError(err, 'Could not load your rides.'));
      }
    );

    const uPayments = onSnapshot(
      query(collection(db, 'driver_payments'), where('driverUid', '==', driverUid)),
      (snap) => {
        const list: DriverPayment[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as Omit<DriverPayment, 'id'>), id: d.id }));
        list.sort((a, b) => b.date.localeCompare(a.date) || tsToMillis(b.createdAt) - tsToMillis(a.createdAt));
        setPayments(list);
        setPaymentsLoaded(true);
      },
      (err) => {
        console.warn('Driver payments listener error:', err?.message || err);
        setPaymentsLoaded(true);
        setError(friendlyRidesError(err, 'Could not load your payments.'));
      }
    );

    const uTransports = onSnapshot(
      collection(db, 'ride_transports'),
      (snap) => {
        const list: RideTransport[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as Omit<RideTransport, 'id'>), id: d.id }));
        list.sort((a, b) => a.name.localeCompare(b.name));
        setTransports(list);
      },
      (err) => {
        console.warn('Ride transports listener error:', err?.message || err);
      }
    );

    return () => {
      uRides();
      uPayments();
      uTransports();
    };
  }, [driverUid, enabled]);

  return {
    rides,
    transports,
    payments,
    loaded: ridesLoaded && paymentsLoaded,
    error,
  };
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/**
 * Create a transport name in ride_transports, or reuse an existing one if
 * the same name (ignoring case) already exists.
 */
export async function createOrReuseRideTransport(
  rawName: string,
  actor: RidesActor,
  existingTransports: RideTransport[] = []
): Promise<{ transport: RideTransport; created: boolean }> {
  assertOnline();
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Enter a transport name.');
  if (name.length > 100) throw new Error('Transport name is too long (max 100 characters).');
  const nameLower = name.toLowerCase();

  const localMatch = existingTransports.find((t) => t.nameLower === nameLower);
  if (localMatch) {
    return { transport: localMatch, created: false };
  }

  // Also check Firestore directly in case another driver just added it
  const existingSnap = await getDocs(
    query(collection(db, 'ride_transports'), where('nameLower', '==', nameLower))
  );
  if (!existingSnap.empty) {
    const first = existingSnap.docs[0];
    return {
      transport: { ...(first.data() as Omit<RideTransport, 'id'>), id: first.id },
      created: false,
    };
  }

  try {
    const ref = await addDoc(collection(db, 'ride_transports'), {
      name,
      nameLower,
      createdByUid: actor.uid,
      createdByName: actor.name || 'Driver',
      createdAt: serverTimestamp(),
    });
    return {
      transport: {
        id: ref.id,
        name,
        nameLower,
        createdByUid: actor.uid,
        createdByName: actor.name || 'Driver',
        createdAt: new Date(),
      },
      created: true,
    };
  } catch (err: any) {
    throw new Error(friendlyRidesError(err, 'Could not add transport.'));
  }
}

export interface CreateRideInput {
  driverUid: string;
  driverName: string;
  rideDate: string; // YYYY-MM-DD (IST today or yesterday)
  stops: RideStop[];
  charge: number; // whole rupees > 0
  addedByUid: string;
  addedByName: string;
}

export async function createDriverRide(input: CreateRideInput): Promise<string> {
  assertOnline();
  const today = istTodayISO();
  const yesterday = istYesterdayISO();
  if (input.rideDate !== today && input.rideDate !== yesterday) {
    throw new Error('Only rides from today or yesterday can be added here.');
  }

  if (!Array.isArray(input.stops) || input.stops.length === 0) {
    throw new Error('Add at least one transport.');
  }

  const seenIds = new Set<string>();
  const cleanStops: RideStop[] = [];
  for (const s of input.stops) {
    if (!s.transportId || !s.transportName.trim()) {
      throw new Error('Choose a transport on every row.');
    }
    if (seenIds.has(s.transportId)) {
      throw new Error('The same transport cannot be chosen twice in one ride.');
    }
    seenIds.add(s.transportId);
    const parcels = Math.floor(Number(s.parcels));
    if (!Number.isFinite(parcels) || parcels < 1) {
      throw new Error('Parcels must be at least 1 on every row.');
    }
    cleanStops.push({
      transportId: s.transportId,
      transportName: s.transportName.trim(),
      parcels,
    });
  }

  const charge = Math.floor(Number(input.charge));
  if (!Number.isFinite(charge) || charge <= 0) {
    throw new Error('Enter a ride charge more than ₹0.');
  }

  const totalParcels = cleanStops.reduce((sum, s) => sum + s.parcels, 0);
  const month = input.rideDate.slice(0, 7);
  const rideDateTs = istMidnightTimestamp(input.rideDate);

  try {
    const ref = await addDoc(collection(db, 'rides'), {
      driverUid: input.driverUid,
      driverName: input.driverName.trim() || 'Driver',
      rideDate: input.rideDate,
      rideDateTs,
      month,
      stops: cleanStops,
      totalParcels,
      charge,
      status: 'pending',
      addedByUid: input.addedByUid,
      addedByName: input.addedByName.trim() || 'Driver',
      addedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (err: any) {
    throw new Error(friendlyRidesError(err, 'Could not save ride.'));
  }
}

export async function decideRideStatus(
  rideId: string,
  decision: 'approved' | 'rejected',
  actor: RidesActor
): Promise<void> {
  assertOnline();
  try {
    await updateDoc(doc(db, 'rides', rideId), {
      status: decision,
      decidedByUid: actor.uid,
      decidedByName: actor.name || 'Owner',
      decidedAt: serverTimestamp(),
    });
  } catch (err: any) {
    throw new Error(friendlyRidesError(err, `Could not ${decision === 'approved' ? 'approve' : 'reject'} ride.`));
  }
}

export interface RecordDriverPaymentInput {
  driverUid: string;
  driverName: string;
  type?: DriverPaymentType;
  amount: number;
  mode: DriverPaymentMode;
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM (month this payment is for)
  note?: string;
  actor: RidesActor;
}

export async function recordDriverPayment(input: RecordDriverPaymentInput): Promise<string> {
  assertOnline();
  const amount = Math.round(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Enter a payment amount more than ₹0.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    throw new Error('Choose a valid payment date.');
  }
  if (!/^\d{4}-\d{2}$/.test(input.month)) {
    throw new Error('Invalid payment month.');
  }

  try {
    const ref = await addDoc(collection(db, 'driver_payments'), {
      driverUid: input.driverUid,
      driverName: input.driverName.trim() || 'Driver',
      type: input.type || 'payment',
      amount,
      mode: input.mode,
      date: input.date,
      month: input.month,
      note: (input.note || '').trim(),
      createdByUid: input.actor.uid,
      createdByName: input.actor.name || 'Owner',
      createdAt: serverTimestamp(),
    });
    return ref.id;
  } catch (err: any) {
    throw new Error(friendlyRidesError(err, 'Could not save driver payment.'));
  }
}
