import { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import type {
  PartyLink,
  PartyLinkMember,
} from '../components/trade/partyDirectory';
import { planPartyLinkMutation } from '../components/trade/partyDirectory';

const PARTY_LINKS_COLLECTION = 'party_links';
const MIGRATION_DOC_ID = '_migration';

interface PartyLinksSnapshot {
  links: PartyLink[];
  loaded: boolean;
  migrationDone: boolean;
  permissionBlocked: boolean;
  error: string | null;
}

const listeners = new Set<(s: PartyLinksSnapshot) => void>();
let refCount = 0;
let unsubLinks: (() => void) | null = null;
let migrationInFlight: Promise<void> | null = null;

let currentState: PartyLinksSnapshot = {
  links: [],
  loaded: false,
  migrationDone: false,
  permissionBlocked: false,
  error: null,
};

function emit() {
  const snap: PartyLinksSnapshot = { ...currentState };
  listeners.forEach((fn) => fn(snap));
}

function normalizeMembers(raw: unknown): PartyLinkMember[] {
  if (!Array.isArray(raw)) return [];
  const out: PartyLinkMember[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const role = (item as any).role;
    const accountId = typeof (item as any).accountId === 'string' ? (item as any).accountId.trim() : '';
    const name = typeof (item as any).name === 'string' ? (item as any).name.trim() : '';
    const altKey = typeof (item as any).altKey === 'string' ? (item as any).altKey.trim() : undefined;
    if (
      (role === 'customer' || role === 'supplier' || role === 'driver' || role === 'staff') &&
      accountId
    ) {
      out.push(altKey ? { role, accountId, altKey, name } : { role, accountId, name });
    }
  }
  return out;
}

function startStore() {
  if (unsubLinks) return;
  unsubLinks = onSnapshot(
    collection(db, PARTY_LINKS_COLLECTION),
    (snap) => {
      const links: PartyLink[] = [];
      let migrationDone = false;
      snap.forEach((docSnap) => {
        if (docSnap.id === MIGRATION_DOC_ID) {
          migrationDone = true;
          return;
        }
        const data = docSnap.data() || {};
        const members = normalizeMembers(data.members);
        if (members.length >= 2) {
          links.push({
            id: docSnap.id,
            members,
            createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
            createdBy: typeof data.createdBy === 'string' ? data.createdBy : undefined,
            createdByName: typeof data.createdByName === 'string' ? data.createdByName : undefined,
          });
        }
      });
      currentState = {
        links,
        loaded: true,
        migrationDone,
        permissionBlocked: false,
        error: null,
      };
      emit();
    },
    (err) => {
      const msg = String(err?.message || '');
      const isPerm = /permission|insufficient/i.test(msg);
      currentState = {
        ...currentState,
        loaded: true,
        permissionBlocked: isPerm,
        error: isPerm ? null : msg || 'Could not load linked accounts.',
      };
      emit();
    }
  );
}

function stopStore() {
  if (unsubLinks) {
    unsubLinks();
    unsubLinks = null;
  }
  currentState = {
    links: [],
    loaded: false,
    migrationDone: false,
    permissionBlocked: false,
    error: null,
  };
}

export function usePartyLinks(enabled = true): PartyLinksSnapshot {
  const [snap, setSnap] = useState<PartyLinksSnapshot>(() =>
    enabled
      ? { ...currentState }
      : { links: [], loaded: true, migrationDone: false, permissionBlocked: false, error: null }
  );

  useEffect(() => {
    if (!enabled) {
      setSnap({
        links: [],
        loaded: true,
        migrationDone: false,
        permissionBlocked: false,
        error: null,
      });
      return;
    }
    const listener = (next: PartyLinksSnapshot) => setSnap(next);
    listeners.add(listener);
    refCount += 1;
    if (refCount === 1) {
      startStore();
    } else {
      setSnap({ ...currentState });
    }
    return () => {
      listeners.delete(listener);
      refCount = Math.max(0, refCount - 1);
      if (refCount === 0) {
        stopStore();
      }
    };
  }, [enabled]);

  return snap;
}

function cleanMemberForFirestore(m: PartyLinkMember): Record<string, string> {
  const obj: Record<string, string> = {
    role: m.role,
    accountId: m.accountId,
    name: m.name,
  };
  if (m.altKey) obj.altKey = m.altKey;
  return obj;
}

/**
 * One-time migration on first load: stores previously matched multi-role groups
 * into Firestore `party_links` with deterministic IDs and a `_migration` marker
 * so existing merged accounts stay merged without changing any other records.
 */
export async function migrateLegacyPartyLinksIfNeeded(
  legacyLinks: PartyLink[],
  actor: { uid?: string | null; name?: string | null }
): Promise<void> {
  if (
    !currentState.loaded ||
    currentState.permissionBlocked ||
    currentState.migrationDone
  ) {
    return;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (migrationInFlight) return migrationInFlight;

  migrationInFlight = (async () => {
    try {
      const batch = writeBatch(db);
      const now = new Date().toISOString();
      const existingIds = new Set(currentState.links.map((l) => l.id));

      for (const link of legacyLinks) {
        if (link.members.length < 2) continue;
        if (existingIds.has(link.id)) continue;
        const ref = doc(db, PARTY_LINKS_COLLECTION, link.id);
        batch.set(ref, {
          members: link.members.map(cleanMemberForFirestore),
          createdAt: now,
          ...(actor.uid ? { createdBy: actor.uid } : {}),
          ...(actor.name ? { createdByName: actor.name } : {}),
        });
      }

      batch.set(doc(db, PARTY_LINKS_COLLECTION, MIGRATION_DOC_ID), {
        version: 1,
        migratedAt: now,
        count: legacyLinks.length,
        ...(actor.uid ? { migratedBy: actor.uid } : {}),
      });

      await batch.commit();
    } catch {
      // Silently ignore if Firestore rules for party_links aren't deployed yet
    } finally {
      migrationInFlight = null;
    }
  })();

  return migrationInFlight;
}

export async function linkPartyAccounts(
  existingLinks: PartyLink[],
  memberA: PartyLinkMember,
  memberB: PartyLinkMember,
  actor: { uid?: string | null; name?: string | null }
): Promise<string> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('No internet connection — nothing was saved.');
  }
  const plan = planPartyLinkMutation(existingLinks, memberA, memberB);
  if (plan.kind === 'error') {
    throw new Error(plan.message);
  }
  if (plan.kind === 'noop') {
    return plan.linkId;
  }

  try {
    const batch = writeBatch(db);
    const now = new Date().toISOString();
    const targetRef =
      plan.kind === 'create'
        ? doc(collection(db, PARTY_LINKS_COLLECTION))
        : doc(db, PARTY_LINKS_COLLECTION, plan.targetLinkId);

    const payload: Record<string, any> = {
      members: plan.members.map(cleanMemberForFirestore),
      updatedAt: now,
    };
    if (plan.kind === 'create') {
      payload.createdAt = now;
      if (actor.uid) payload.createdBy = actor.uid;
      if (actor.name) payload.createdByName = actor.name;
      batch.set(targetRef, payload);
    } else {
      batch.update(targetRef, payload);
      for (const delId of plan.deleteLinkIds) {
        batch.delete(doc(db, PARTY_LINKS_COLLECTION, delId));
      }
    }

    await batch.commit();
    return targetRef.id;
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (/permission|insufficient/i.test(msg)) {
      throw new Error('Could not save link. Firestore rules for party_links are not enabled yet.');
    }
    throw new Error(msg || 'Could not link accounts.');
  }
}

export async function unlinkPartyGroup(linkId: string): Promise<void> {
  if (!linkId) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('No internet connection — nothing was saved.');
  }
  try {
    await deleteDoc(doc(db, PARTY_LINKS_COLLECTION, linkId));
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (/permission|insufficient/i.test(msg)) {
      throw new Error('Could not unlink. Firestore rules for party_links are not enabled yet.');
    }
    throw new Error(msg || 'Could not unlink accounts.');
  }
}
