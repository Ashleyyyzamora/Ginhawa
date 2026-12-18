import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useLive } from '../live.jsx';
import Icon from './Icon.jsx';
import Backdrop from './Backdrop.jsx';
import { useTheme } from '../theme.js';
import { WARN_BEFORE_MS, fmtLeft, useAdmin, useNow } from '../auth.jsx';
import { useUi } from './ui.jsx';

const PULL_TRIGGER = 64;

export default function Layout() {
  const { devices, refreshAll } = useLive();
  const location = useLocation();
  const openAlerts = devices?.reduce((n, d) => n + d.open_alerts, 0) ?? 0;
  const tabs = [
    { to: '/', icon: 'home', label: 'Stations', end: true },
    { to: '/alerts', icon: 'bell', label: 'Alerts', badge: openAlerts },
    { to: '/settings', icon: 'gear', label: 'Settings' },
  ];
  const activeTab = tabs.findIndex((t) => (t.end ? location.pathname === t.to : location.pathname.startsWith(t.to)));

  // A newly opened page starts at the top; going back keeps where you were.
  const navType = useNavigationType();
  useEffect(() => {
    if (navType !== 'POP') window.scrollTo(0, 0);
  }, [location.pathname, navType]);

  // Pull-to-refresh (touch only): drag down from the top of the page.
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const startY = useRef(null);
  const onTouchStart = (e) => {
    startY.current = window.scrollY <= 0 && !refreshing ? e.touches[0].clientY : null;
  };
  const onTouchMove = (e) => {
    if (startY.current == null) return;
    const dy = e.touches[0].clientY - startY.current;
    setPull(dy > 0 ? Math.min(dy * 0.5, 96) : 0);
  };
  const onTouchEnd = async () => {
    startY.current = null;
    if (pull >= PULL_TRIGGER) {
      setRefreshing(true);
      setPull(PULL_TRIGGER);
      await refreshAll().finally(() => setRefreshing(false));
    }
    setPull(0);
  };

  return (
    <div className="shell">
      <Backdrop />
      <div
        className={`ptr ${refreshing ? 'ptr-spinning' : ''}`}
        style={{ height: pull, opacity: Math.min(1, pull / PULL_TRIGGER) }}
        aria-hidden={!refreshing}
      >
        <Icon name="refresh" size={20} style={{ transform: `rotate(${pull * 4}deg)` }} />
        <span>{refreshing ? 'Refreshing…' : pull >= PULL_TRIGGER ? 'Release to refresh' : 'Pull to refresh'}</span>
      </div>
      <main className="content" key={location.pathname} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
        <Outlet />
      </main>
      <SignInEnding />
      <div className="edge-fade" aria-hidden="true" />
      <nav className="tabbar" aria-label="Main" style={{ '--tabs': tabs.length, gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
        {/* Liquid-glass "lens" that slides to the selected tab (hidden on pages without a tab, e.g. a station). */}
        <span className="tab-lens" aria-hidden="true" style={{ '--i': Math.max(0, activeTab), opacity: activeTab < 0 ? 0 : 1 }} />
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className="tab">
            <span className="tab-icon">
              <Icon name={t.icon} />
              {t.badge > 0 && <span className="tab-badge" aria-label={`${t.badge} open alerts`}>{t.badge}</span>}
            </span>
            <span>{t.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

/** The app's mark (wind lines on the sky gradient) and name. */
function BrandMark() {
  return (
    <span className="brand-mark">
      <svg viewBox="0 0 512 512" aria-hidden="true">
        <defs>
          <linearGradient id="brand-sky" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#1fa8f0" />
            <stop offset="1" stopColor="#1663e0" />
          </linearGradient>
        </defs>
        <rect width="512" height="512" rx="120" fill="url(#brand-sky)" />
        <path d="M112 212c60 0 60-40 120-40s60 40 120 40 48-24 48-24" fill="none" stroke="#fff" strokeWidth="40" strokeLinecap="round" />
        <path d="M112 300c60 0 60-40 120-40s60 40 120 40 48-24 48-24" fill="none" stroke="#bfe6ff" strokeWidth="40" strokeLinecap="round" />
        <path d="M112 388c60 0 60-40 120-40s60 40 120 40" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="40" strokeLinecap="round" />
      </svg>
      Ginhawa
    </span>
  );
}

/** 5 minutes before an admin sign-in ends: a banner with a countdown and "Stay logged in". */
function SignInEnding() {
  const { session, extend } = useAdmin();
  const { toast } = useUi();
  const [dismissed, setDismissed] = useState(null);
  const [busy, setBusy] = useState(false);
  const now = useNow(1000);
  if (!session) return null;
  const left = session.expires - now;
  if (left > WARN_BEFORE_MS || left <= 0 || dismissed === session.expires) return null;
  const stay = async () => {
    setBusy(true);
    try {
      await extend();
      toast('Logged in for 12 more hours');
    } catch (err) {
      toast(err.message, { tone: 'danger' });
      setDismissed(session.expires);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="exp-banner" role="alert">
      <div className="exp-text">
        Admin sign-in ends in <b>{fmtLeft(left, { clock: true })}</b>
        {!session.canExtend && <span>Log in again with the team passcode after.</span>}
      </div>
      {session.canExtend && (
        <button className="btn btn-primary" onClick={stay} disabled={busy}>Stay logged in</button>
      )}
      <button className="icon-btn" onClick={() => setDismissed(session.expires)} aria-label="Dismiss"><Icon name="close" size={18} /></button>
    </div>
  );
}

/**
 * Apple-style large title: the big title scrolls away and a compact bar with the
 * same title (plus back / action buttons) stays pinned at the top.
 */
export function PageHeader({ title, subtitle, back, action, brand = false }) {
  const titleRef = useRef(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = titleRef.current;
    if (!el || !('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver(([entry]) => setCompact(!entry.isIntersecting), {
      rootMargin: '-56px 0px 0px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <>
      <div className={`navbar ${compact ? 'navbar-compact' : ''}`}>
        <div className="navbar-side">
          {back && (
            <NavLink to={back} className="nav-btn" aria-label="Back">
              <Icon name="back" />
            </NavLink>
          )}
          {brand && !back && <BrandMark />}
        </div>
        <div className="navbar-title" aria-hidden={!compact}>{title}</div>
        <div className="navbar-side navbar-actions">{action}</div>
      </div>
      <header className="large-title" ref={titleRef}>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </header>
    </>
  );
}

/** Quick light/dark switch. Picks the opposite of what is shown now (the Account page also offers "System"). */
export function ThemeToggle() {
  const { theme, setPref } = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button className="nav-btn" onClick={() => setPref(next)} aria-label={`Switch to ${next} mode`} title={`Switch to ${next} mode`}>
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={20} />
    </button>
  );
}

// The header shows the app's connection, never a station's data age: "Live" only while the
// live connection is confirmed (it answers the app's pings), "Updating…" while data is loading.
const CONNECTION = {
  live: ['Live', 'Connected. New readings appear as soon as stations send them.'],
  updating: ['Updating…', 'Loading the latest station data.'],
  connecting: ['Connecting…', 'Connecting to the server.'],
  offline: ['Offline', 'No connection to the server. Retrying automatically; the data shown may be old.'],
};

export function ConnectionPill() {
  const { status, syncing } = useLive();
  const state = status === 'live' ? (syncing ? 'updating' : 'live') : status;
  const [text, title] = CONNECTION[state];
  return (
    <span className={`pill pill-${state}`} role="status" title={title}>
      <span className="dot" aria-hidden="true" /> {text}
    </span>
  );
}
