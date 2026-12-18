import { useState } from 'react';
import { apiBase, connectServer } from '../api.js';
import { AirFlow } from './Backdrop.jsx';
import { usePageMode } from '../tint.js';

/** Server address field; on success the app restarts on the new server. */
export function ServerForm({ submitLabel = 'Connect', onCancel }) {
  const [value, setValue] = useState(apiBase());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await connectServer(value);
      window.location.replace('/'); // start over: live connection, stations and settings from this server
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form className="form server-form" onSubmit={submit}>
      <label>
        Server address
        <input type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          placeholder="https://…" value={value} onChange={(e) => setValue(e.target.value)} required />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Connecting…' : submitLabel}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
    </form>
  );
}

/** First start of the Android app: ask where the Ginhawa server is. */
export default function ConnectServer() {
  usePageMode('blue');
  return (
    <main className="auth-page">
      <AirFlow />
      <div className="auth-brand">
        <img src="/icon-192.png" width="84" height="84" alt="" />
        <h1>Ginhawa</h1>
        <p className="muted">Enter your Ginhawa server's address to see live air quality.</p>
      </div>
      <div className="card">
        <ServerForm />
      </div>
    </main>
  );
}
