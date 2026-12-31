import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler, tokenStore } from './api.js';
import { useUi } from './components/ui.jsx';

// There are no user accounts: anyone can view. The Ginhawa team signs in with the admin
// passcode (Settings → Admin login) to rename stations, set thresholds and remove stations.
// A sign-in lasts 12 hours; 5 minutes before the end the app offers "Stay logged in".
const AdminContext = createContext(null);
export const WARN_BEFORE_MS = 5 * 60 * 1000;

export function AdminProvider({ children }) {
  const { toast } = useUi();
  // { expires: ms on this phone's clock, signedInAt, canExtend } while signed in, else null.
  const [session, setSession] = useState(null);
  const [checking, setChecking] = useState(() => !!tokenStore.get());
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const signOut = useCallback((reason) => {
    tokenStore.set(null);
    setSession(null);
    if (reason === 'ended') toastRef.current('Admin sign-in ended. Log in again.', { tone: 'danger', duration: 5000 });
  }, []);

  const loadSession = useCallback(async () => {
    const { session: s } = await api.adminMe();
    const skew = Date.parse(s.now) - Date.now(); // the phone's clock may be off
    setSession({ expires: Date.parse(s.expires_at) - skew, signedInAt: s.signed_in_at, canExtend: s.can_extend });
  }, []);

  useEffect(() => {
    // A team-only request refused because the sign-in ended (12 hours, or signed out from another device).
    setUnauthorizedHandler(() => signOut('ended'));
    if (!tokenStore.get()) return;
    loadSession().catch(() => signOut()).finally(() => setChecking(false));
  }, [signOut, loadSession]);

  // Signed out when the 12 hours are over, also after the phone was asleep.
  useEffect(() => {
    if (!session) return;
    const check = () => Date.now() >= session.expires && signOut('ended');
    const timer = setTimeout(check, Math.min(session.expires - Date.now() + 500, 2 ** 31 - 1));
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [session, signOut]);

  const adopt = async ({ token }) => {
    tokenStore.set(token);
    await loadSession();
  };
  const signIn = async (passcode) => adopt(await api.adminLogin(passcode));
  const extend = async () => adopt(await api.adminRefresh());
  const signOutOthers = async () => adopt(await api.adminLogoutAll());

  return (
    <AdminContext.Provider value={{ isAdmin: !!session, checking, session, signIn, signOut, extend, signOutOthers }}>
      {children}
    </AdminContext.Provider>
  );
}

export const useAdmin = () => useContext(AdminContext);

/** The current time, updated every `ms` (for countdowns). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** 299 s -> "4:59"; 2 h 5 min -> "2 h 5 min". */
export function fmtLeft(ms, { clock = false } = {}) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (clock || s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}
