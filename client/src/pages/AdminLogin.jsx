import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { fmtLeft, useAdmin, useNow } from '../auth.jsx';
import { useUi } from '../components/ui.jsx';
import { PageHeader } from '../components/Layout.jsx';
import Icon from '../components/Icon.jsx';
import { usePageMode } from '../tint.js';

// Small admin login for the Ginhawa team (shared passcode). Reached from Settings → "Admin login".
// Everyone else uses the app without logging in. After 5 wrong passcodes from one network the server
// pauses login for 15 minutes; the form then becomes a lock card with a countdown.
const PAUSE_KEY = 'ginhawa.loginPaused';

function readPause() {
  try {
    const p = JSON.parse(localStorage.getItem(PAUSE_KEY) ?? 'null');
    return p && p.until > Date.now() ? p : null;
  } catch {
    return null;
  }
}
function savePause(p) {
  try {
    if (p) localStorage.setItem(PAUSE_KEY, JSON.stringify(p));
    else localStorage.removeItem(PAUSE_KEY);
  } catch {
    // private mode: the lock card still shows until the page is left
  }
}

export default function AdminLogin() {
  const { isAdmin, signIn } = useAdmin();
  const { toast } = useUi();
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pause, setPause] = useState(readPause);
  usePageMode('blue');

  if (isAdmin) return <Navigate to="/" replace />;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(passcode); // isAdmin turns true and the redirect above opens the stations
      toast('Logged in as admin');
    } catch (err) {
      const { tries_left: left, retry_after_s: wait } = err.data ?? {};
      if (wait) {
        const p = {
          until: Date.now() + wait * 1000,
          total: Math.max(wait, 15 * 60) * 1000,
          everyone: /sign-in attempts/i.test(err.message),
        };
        savePause(p);
        setPause(p);
        setPasscode('');
      } else if (left != null) {
        setError(`Incorrect passcode · ${left} ${left === 1 ? 'try' : 'tries'} left`);
      } else {
        setError(err.message);
      }
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Admin login" subtitle="For the Ginhawa team" back="/settings" />
      {pause ? (
        <LockCard pause={pause} onEnd={() => { savePause(null); setPause(null); }} />
      ) : (
        <form className="card form admin-login" onSubmit={submit}>
          <span className="connect-icon"><Icon name="lock" size={26} /></span>
          <label>
            Team passcode
            <input type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoFocus
              autoComplete="current-password" required />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Log in'}</button>
          <p className="muted small">
            Admins can rename stations, set alert thresholds, acknowledge alerts and remove stations. You don't need
            to log in to view air quality. After 5 wrong passcodes, login pauses for 15 minutes.
          </p>
        </form>
      )}
    </>
  );
}

function LockCard({ pause, onEnd }) {
  const now = useNow(250);
  const left = pause.until - now;
  useEffect(() => {
    if (left <= 0) onEnd();
  }, [left, onEnd]);
  return (
    <div className="card lock-card" role="status">
      <span className="lock-icon"><Icon name="lock" size={28} /></span>
      <h2>Login paused</h2>
      <p className="muted">
        {pause.everyone ? 'Too many sign-in attempts right now.' : 'Too many wrong passcodes from this network.'}
      </p>
      <div className="lock-timer" aria-label={`Try again in ${fmtLeft(left, { clock: true })}`}>{fmtLeft(left, { clock: true })}</div>
      <div className="lock-bar" aria-hidden="true"><i style={{ width: `${Math.max(0, (left / pause.total) * 100)}%` }} /></div>
      <p className="muted small">You can try again when the timer ends. Air quality stays open to everyone.</p>
      <Link className="btn" to="/">View stations</Link>
    </div>
  );
}
