// "Customer app" card on a customer's page: switch it on with the customer's Gmail,
// send them the link on WhatsApp, switch it off again.

import React, { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, onSnapshot, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { MessageCircle, RefreshCw } from 'lucide-react';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/AuthContext';
import { useTrade } from '../../context/TradeContext';
import { CustomerAccount } from './customerKhata';
import { loadAllForPortal } from './CustomerPortalSync';
import { buildFromAll, clean, CUSTOMER_APP_URL, hashData, isLikelyEmail, PORTAL_COLLECTION, PORTAL_VERSION, PortalDoc, portalId } from './customerPortal';

const waPhone = (phone: string) => {
  const d = (phone || '').replace(/\D/g, '');
  return d.length === 10 ? `91${d}` : d;
};

const friendly = (e: any, fallback: string) =>
  String(e?.code || e?.message || '').includes('permission-denied')
    ? 'Not allowed yet: the customer app database rule is not live. Paste the deploy prompt into Gemini, then try again.'
    : e?.message || fallback;

const ago = (iso?: string) => {
  const t = new Date(iso || '').getTime();
  if (!Number.isFinite(t)) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} hr ago` : new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

export const CustomerAppCard: React.FC<{ account: CustomerAccount }> = ({ account }) => {
  const { permissions, role } = useAuth();
  const { savedCustomers } = useTrade();
  const p = permissions as unknown as Record<string, boolean>;
  const canManage = role === 'admin' || Boolean(p.canEditSales);

  const [portal, setPortal] = useState<PortalDoc | null>(null);
  const [email, setEmail] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return onSnapshot(
      query(collection(db, PORTAL_COLLECTION), where('customerKey', '==', account.key)),
      (snap) => setPortal(snap.empty ? null : (snap.docs[0].data() as PortalDoc)),
      () => setPortal(null)
    );
  }, [account.key]);

  const on = Boolean(portal?.enabled);

  const build = async (gmail: string) => {
    const all = await loadAllForPortal();
    const built = buildFromAll(all.sales, all.returns, all.advances, savedCustomers, account.key, account.savedCustomerId);
    if (!built) throw new Error('Could not find this customer’s bills.');
    const docData: PortalDoc = {
      v: PORTAL_VERSION,
      email: gmail,
      customerKey: account.key,
      savedCustomerId: account.savedCustomerId || '',
      customerName: account.name,
      enabled: true,
      data: built.data,
      hash: hashData(built.data),
      updatedAt: new Date().toISOString(),
    };
    await setDoc(doc(db, PORTAL_COLLECTION, gmail), clean(docData));
  };

  const turnOn = async (raw: string) => {
    const gmail = portalId(raw);
    if (!isLikelyEmail(gmail)) {
      setError('Type the customer’s Gmail, for example name@gmail.com');
      return;
    }
    setError(null);
    setBusy('on');
    try {
      const existing = await getDoc(doc(db, PORTAL_COLLECTION, gmail));
      if (existing.exists() && (existing.data() as PortalDoc).customerKey !== account.key) {
        setError(`This Gmail is already linked to ${(existing.data() as PortalDoc).customerName}.`);
        return;
      }
      await build(gmail);
      if (portal && portal.email !== gmail) await deleteDoc(doc(db, PORTAL_COLLECTION, portal.email));
      setEditing(false);
    } catch (e: any) {
      setError(friendly(e, 'Could not turn on the customer app.'));
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    if (!portal) return;
    setBusy('off');
    try {
      await updateDoc(doc(db, PORTAL_COLLECTION, portal.email), { enabled: false, data: null, hash: '', updatedAt: new Date().toISOString() });
    } catch (e: any) {
      setError(friendly(e, 'Could not switch it off.'));
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    if (!portal) return;
    setBusy('refresh');
    try {
      await build(portal.email);
    } catch (e: any) {
      setError(friendly(e, 'Could not refresh.'));
    } finally {
      setBusy(null);
    }
  };

  const message = encodeURIComponent(
    `Hello ${account.name}, you can now see your bills, payments and balance from Power Track Industries in our customer app:\n${CUSTOMER_APP_URL}\nSign in with your Gmail: ${portal?.email || ''}`
  );
  const waHref = account.phone ? `https://wa.me/${waPhone(account.phone)}?text=${message}` : `https://wa.me/?text=${message}`;

  return (
    <section className={`rounded-2xl bg-white p-4 shadow-2xs flex flex-col gap-3 ${on ? 'border-2 border-slate-900' : 'border border-slate-200'}`}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-[11px] font-extrabold tracking-wider text-slate-600">CUSTOMER APP</div>
          <div className="mt-1 text-sm font-extrabold leading-snug text-slate-900">
            {on ? `${account.name} can see their own bills, payments and balance` : 'Let this customer see their own bills, payments and balance'}
          </div>
        </div>
        {canManage && (
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label="Customer app access"
            disabled={busy !== null}
            onClick={() => (on ? turnOff() : portal?.email ? turnOn(portal.email) : setEditing(true))}
            className={`mt-0.5 flex h-8 w-[52px] shrink-0 items-center rounded-full p-[3px] transition-colors ${on ? 'justify-end bg-emerald-700' : 'justify-start bg-slate-300'}`}
          >
            <span className="h-[26px] w-[26px] rounded-full bg-white shadow" />
          </button>
        )}
      </div>

      {(editing || (!on && !portal)) && canManage && (
        <div className="flex flex-col gap-2">
          <label className="text-xs font-extrabold text-slate-600" htmlFor={`cust-gmail-${account.key}`}>
            Customer’s Gmail
          </label>
          <div className="flex gap-2">
            <input
              id={`cust-gmail-${account.key}`}
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@gmail.com"
              className="h-11 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-[15px]"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => turnOn(email)}
              className="h-11 shrink-0 rounded-xl bg-slate-900 px-4 text-sm font-extrabold text-white disabled:opacity-60"
            >
              {busy === 'on' ? 'Turning on…' : 'Turn on'}
            </button>
          </div>
        </div>
      )}

      {portal && (
        <div className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
          <span className="text-[12.5px] font-semibold text-slate-600">Signs in with</span>
          <span className="min-w-0 truncate font-mono text-[13px] font-extrabold text-slate-900">{portal.email}</span>
          {canManage && !editing && (
            <button type="button" onClick={() => { setEmail(portal.email); setEditing(true); }} className="shrink-0 text-xs font-bold text-blue-700">
              Change
            </button>
          )}
        </div>
      )}

      {on && (
        <>
          <a
            href={CUSTOMER_APP_URL ? waHref : undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={!CUSTOMER_APP_URL}
            className={`flex h-12 items-center justify-center gap-2 rounded-xl text-sm font-extrabold text-white no-underline ${CUSTOMER_APP_URL ? 'bg-emerald-700' : 'bg-emerald-700/50 pointer-events-none'}`}
          >
            <MessageCircle size={18} />
            Send app link on WhatsApp
          </a>
          <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
            <span>Customer copy updated {ago(portal?.updatedAt)}</span>
            {canManage && (
              <button type="button" onClick={refresh} disabled={busy !== null} className="flex items-center gap-1 font-bold text-blue-700 disabled:opacity-60">
                <RefreshCw size={13} className={busy === 'refresh' ? 'animate-spin' : ''} />
                Refresh
              </button>
            )}
          </div>
        </>
      )}

      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-semibold text-rose-800">{error}</div>}

      <p className="text-xs leading-snug text-slate-600">
        {on
          ? 'They sign in with this Gmail. Turn the switch off and they can’t sign in any more. Cost prices, stock and other customers are never shown.'
          : 'They will sign in with Google using this Gmail and see only their own account.'}
      </p>
    </section>
  );
};
