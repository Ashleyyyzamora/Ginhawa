import { Link } from 'react-router-dom';
import { useAdmin } from '../auth.jsx';
import { useUi } from '../components/ui.jsx';
import { ConnectionPill, PageHeader } from '../components/Layout.jsx';
import Icon from '../components/Icon.jsx';
import { useLive } from '../live.jsx';
import { useTheme } from '../theme.js';
import { API_BASE } from '../api.js';

const THEMES = [
  { key: 'system', label: 'System', icon: 'monitor' },
  { key: 'light', label: 'Light', icon: 'sun' },
  { key: 'dark', label: 'Dark', icon: 'moon' },
];

/** Admin status for the team; the login itself is a small link at the bottom of Settings. */
function AdminSection() {
  const { isAdmin, signOut } = useAdmin();
  const { toast } = useUi();
  if (!isAdmin) return null;
  return (
    <section className="group">
      <h2 className="group-title">Admin</h2>
      <div className="group-body">
        <div className="row">
          <span>Logged in as admin</span>
          <span className="badge badge-brand">Admin</span>
        </div>
        <button className="row row-button row-danger" onClick={() => { signOut(); toast('Logged out'); }}>Log out</button>
      </div>
      <p className="group-footer">
        Open a station and tap ⚙ to rename it, set its alert thresholds or remove it. To add a station, flash the
        Ginhawa firmware onto it and switch it on: it joins and names itself from its GPS location.
      </p>
    </section>
  );
}

export default function Settings() {
  const { devices } = useLive();
  const { pref, setPref } = useTheme();
  const { isAdmin } = useAdmin();

  return (
    <>
      <PageHeader title="Settings" action={<ConnectionPill />} />

      <section className="group">
        <h2 className="group-title">Appearance</h2>
        <div className="group-body">
          <div className="theme-picker" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.key} role="radio" aria-checked={pref === t.key} className={`theme-option theme-${t.key}`} onClick={() => setPref(t.key)}>
                <span className="theme-preview" aria-hidden="true">
                  <span /><span /><span />
                </span>
                <span className="theme-label">
                  <Icon name={t.icon} size={16} /> {t.label}
                </span>
              </button>
            ))}
          </div>
        </div>
        <p className="group-footer">“System” follows your phone's light or dark setting.</p>
      </section>

      <AdminSection />

      <section className="group">
        <h2 className="group-title">Network</h2>
        <div className="group-body">
          <div className="row"><span>Stations</span><span className="muted">{devices?.length ?? '—'}</span></div>
          <div className="row"><span>Server</span><span className="muted truncate">{API_BASE || window.location.origin}</span></div>
        </div>
      </section>

      <section className="group">
        <h2 className="group-title">About the readings</h2>
        <div className="group-body">
          <p className="row-text small">
            <strong>AQI</strong> is calculated from PM2.5 using the US EPA 2024 breakpoints, and a station's colour and
            category follow its AQI. <strong>VOC</strong> and <strong>NOx</strong> are shown as an index, where 100 (VOC)
            and 1 (NOx) are the normal level for that spot; higher means more gas than usual, and they have their own status
            and alerts. <strong>NO₂</strong>, <strong>CO</strong> and <strong>O₃</strong> are in µg/m³, with the WHO
            guideline in each reading's info.
          </p>
        </div>
      </section>

      {!isAdmin && (
        <p className="admin-link">
          <Link to="/admin">Admin login</Link>
        </p>
      )}
    </>
  );
}
