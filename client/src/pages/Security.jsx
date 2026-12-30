import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAdmin } from '../auth.jsx';
import { PageHeader } from '../components/Layout.jsx';
import { useUi } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { fmtTime } from '../format.js';

// Security page for the team (Settings → Admin → Security): what the server blocked or refused in the
// last 7 days, sign-ins, and "Sign out all other devices". Addresses come shortened from the server.

// event -> [icon, tone, title]
const EVENTS = {
  admin_login: ['login', 'ok', 'Admin logged in'],
  admin_session_extended: ['refresh', 'ok', 'Stayed logged in'],
  admin_sessions_revoked: ['logout', 'info', 'Other devices signed out'],
  admin_login_failed: ['close', 'warn', 'Wrong passcode'],
  admin_login_paused: ['lock', 'bad', 'Login paused for 15 minutes'],
  admin_login_locked: ['lock', 'bad', 'Login tried while paused'],
  admin_login_rate_limited: ['lock', 'bad', 'Many wrong passcodes from many networks (answers slowed)'],
  api_rate_limited: ['avoid', 'bad', 'Too many requests'],
  export_rate_limited: ['avoid', 'bad', 'Too many CSV downloads'],
  live_connection_refused: ['avoid', 'bad', 'Too many live connections'],
  live_connection_flooding: ['avoid', 'bad', 'Live connection closed: too many messages'],
  device_key_rejected: ['station', 'warn', 'Station refused: wrong key'],
  device_key_missing: ['station', 'warn', 'Station refused: no key'],
  ingest_locked: ['lock', 'bad', 'Station paused: too many wrong keys'],
  ingest_rate_limited: ['avoid', 'bad', 'Station sending too often'],
  readings_too_old: ['clock', 'warn', 'Old readings refused'],
  enroll_rejected: ['station', 'warn', 'New station refused: wrong setup key'],
  enroll_locked: ['lock', 'bad', 'Station setup paused: too many wrong keys'],
  enroll_rate_limited: ['avoid', 'bad', 'Too many new stations'],
  enroll_blocked: ['avoid', 'bad', 'Removed station tried to rejoin'],
  station_enrolled: ['plus', 'ok', 'Station joined'],
  station_rekeyed: ['refresh', 'info', 'Station joined again'],
  enroll_rejoin_refused: ['avoid', 'bad', 'Registered station asked to join again (waiting for the team)'],
  station_rejoin_allowed: ['refresh', 'info', 'Team allowed a station to join again'],
  station_updated: ['gear', 'info', 'Station settings changed'],
  station_removed: ['close', 'info', 'Station removed'],
};
const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'signin', label: 'Sign-ins' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'station', label: 'Stations' },
];
const REFUSED_STATION = new Set(['device_key_rejected', 'device_key_missing', 'ingest_locked', 'readings_too_old', 'enroll_rejected', 'enroll_locked', 'enroll_blocked', 'enroll_rejoin_refused']);

const dayKey = (d) => new Date(d).toDateString();
const isToday = (d) => dayKey(d) === new Date().toDateString();

/** Today's status for Settings and the top of the Security page. */
export function securityStatus(data) {
  if (!data) return null;
  const blockedToday = data.events.filter((e) => e.kind === 'blocked' && isToday(e.at)).length;
  if (data.paused.length) {
    const until = Math.max(...data.paused.map((p) => Date.parse(p.until)));
    return {
      tone: 'bad',
      title: data.paused.length === 1 ? 'Login paused for one network' : `Login paused for ${data.paused.length} networks`,
      text: `Too many wrong passcodes · unlocks at ${fmtTime(until)}`,
      short: 'Login paused',
    };
  }
  if (blockedToday) {
    return {
      tone: 'warn',
      title: `${blockedToday} blocked today`,
      text: 'Wrong passcodes and refused requests were stopped.',
      short: `${blockedToday} blocked today`,
    };
  }
  return { tone: 'ok', title: 'All clear', text: 'Nothing blocked today.', short: 'All clear' };
}

function subLine(e) {
  const d = e.detail ?? {};
  const parts = [];
  if (e.event === 'admin_login_paused' && d.count) parts.push(`${d.count} wrong passcodes`);
  if (e.event === 'readings_too_old' && d.count) parts.push(`${d.count} older than 48 hours`);
  if (d.station) parts.push(d.station);
  if (e.event === 'station_updated' && d.fields) parts.push(String(d.fields).replace(/_/g, ' ').replace(/,/g, ', '));
  if (e.kind === 'signin' && e.device) parts.push(e.device);
  if (e.ip && e.kind !== 'signin') parts.push(e.ip);
  return parts.join(' · ');
}

function dayTitle(d) {
  const date = new Date(d);
  if (isToday(date)) return 'Today';
  if (dayKey(date) === new Date(Date.now() - 86400e3).toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

export default function Security() {
  const { isAdmin, checking, signOutOthers } = useAdmin();
  const { toast, confirm } = useUi();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('all');

  const load = useCallback(() => {
    api.adminSecurity().then(setData).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  const groups = useMemo(() => {
    const out = [];
    for (const e of data?.events ?? []) {
      if (filter !== 'all' && e.kind !== filter) continue;
      const key = dayKey(e.at);
      if (out.at(-1)?.key !== key) out.push({ key, title: dayTitle(e.at), events: [] });
      out.at(-1).events.push(e);
    }
    return out;
  }, [data, filter]);

  if (!isAdmin && !checking) return <Navigate to="/admin" replace />;

  const count = (fn) => data?.events.filter(fn).length ?? '–';
  const status = securityStatus(data);

  const others = async () => {
    const ok = await confirm({
      title: 'Sign out other devices?',
      message: 'Phones and computers logged in as admin will need the team passcode again. This device stays logged in.',
      confirmLabel: 'Sign out others',
    });
    if (!ok) return;
    try {
      await signOutOthers();
      toast('Other devices signed out');
      load();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  };

  return (
    <>
      <PageHeader title="Security" subtitle="Last 7 days" back="/settings" />
      {error && <p className="error">{error}</p>}
      {status && (
        <section className="group">
          <div className="group-body">
            <div className="sec-status">
              <span className={`shield shield-lg ${status.tone}`}><Icon name={status.tone === 'bad' ? 'lock' : 'shield'} size={24} /></span>
              <div><b>{status.title}</b><span>{status.text}</span></div>
            </div>
          </div>
        </section>
      )}
      <div className="sec-tiles">
        <div className="sec-tile"><b>{count((e) => e.event === 'admin_login')}</b><span>Sign-ins</span></div>
        <div className="sec-tile"><b>{count((e) => e.event === 'admin_login_failed')}</b><span>Wrong passcodes</span></div>
        <div className="sec-tile"><b>{count((e) => REFUSED_STATION.has(e.event))}</b><span>Stations refused</span></div>
      </div>
      <div className="chips sec-chips" role="tablist" aria-label="Filter">
        {FILTERS.map((f) => (
          <button key={f.key} role="tab" aria-selected={filter === f.key} className={`chip ${filter === f.key ? 'active' : ''}`}
            onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      {data && !groups.length && <p className="empty muted">Nothing here in the last 7 days.</p>}
      {groups.map((g) => (
        <section className="group" key={g.key}>
          <h2 className="group-title">{g.title}</h2>
          <div className="group-body">
            {g.events.map((e) => {
              const [icon, tone, title] = EVENTS[e.event] ?? ['info', 'info', e.event.replace(/_/g, ' ')];
              return (
                <div className="ev" key={e.id}>
                  <span className={`shield ${tone}`}><Icon name={icon} size={16} /></span>
                  <div className="ev-text"><b>{title}</b><span>{subLine(e)}</span></div>
                  <time dateTime={e.at}>{fmtTime(e.at)}</time>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      <section className="group">
        <div className="group-body">
          <button className="row row-button row-brand" onClick={others}>Sign out all other devices</button>
        </div>
        <p className="group-footer">
          Lost a phone? This signs out every other device logged in as admin. Changing the team passcode signs everyone out.
          Addresses are shortened, and events are kept for 30 days.
        </p>
      </section>
    </>
  );
}
