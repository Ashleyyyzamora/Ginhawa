import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtLeft, useAdmin, useNow } from '../auth.jsx';
import { useUi } from '../components/ui.jsx';
import { ConnectionPill, PageHeader } from '../components/Layout.jsx';
import Icon from '../components/Icon.jsx';
import { useLive } from '../live.jsx';
import { useTheme } from '../theme.js';
import { ANDROID_APP_URL, useInstall } from '../install.js';
import { api, canChangeServer, isNativeApp, serverLabel } from '../api.js';
import { ServerForm } from '../components/ConnectServer.jsx';
import { securityStatus } from './Security.jsx';

// Shown until the team writes its own text. **word** is shown in bold; a new line starts a new paragraph.
const DEFAULT_ABOUT = [
  "The **air quality number** is one number for how clean the air is: the higher it is, the worse the air. It is the Philippine DENR Air Quality Index (AQI), with six categories: Good, Fair, Unhealthy for Sensitive Groups, Very Unhealthy, Acutely Unhealthy and Emergency. It is worked out from **fine dust** (PM2.5, DAO 2020-14 breakpoints) and **dust** (PM10), and the higher of the two is shown, as in the city's air quality bulletin. A station's colour and category follow this number. The large number is the latest reading; the 24-hour average under it uses the last 24 hours, like the city's daily bulletin.",
  '**Chemical fumes** (VOC: fuel, paint, cleaning products, perfume, cooking) and **exhaust gases** (NOx: vehicle engines and burning) are shown from 0 to 10, the numbering CLENRO uses (the sensor index divided by 50). 2.0 for fumes and 0 for exhaust are the normal level for that spot; higher means more than usual, and they have their own status and alerts. They are not part of the air quality number.',
  "**Nitrogen dioxide** (NO₂), **carbon monoxide** (CO) and **ozone** (O₃) are in µg/m³, with the WHO guideline in each reading's info.",
].join('\n');
const ABOUT_MAX = 2000;

/** Plain text with **bold** words; each line is a paragraph. Rendered as text, never as HTML. */
function RichText({ text }) {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line, i) => (
      <p key={i} className="row-text small about-text">
        {line.split(/\*\*(.+?)\*\*/g).map((part, j) => (j % 2 ? <strong key={j}>{part}</strong> : part))}
      </p>
    ));
}

/** "About the readings": everyone reads it; the team can change it (Edit, visible only when logged in). */
function AboutReadings({ isAdmin }) {
  const { toast } = useUi();
  const [text, setText] = useState(null); // null = not loaded yet or no custom text
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState(null); // non-null while editing
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .aboutText()
      .then((r) => alive && setText(r.text))
      .catch(() => {}) // keep the default text if it can't be loaded
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  const shown = text ?? DEFAULT_ABOUT;
  const save = async (value) => {
    setSaving(true);
    try {
      const r = await api.saveAboutText(value);
      setText(r.text);
      setDraft(null);
      toast(r.text ? 'Saved' : 'Back to the default text');
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="group">
      <h2 className="group-title">About the readings</h2>
      <div className="group-body">
        {draft == null ? (
          <>
            {loaded ? <RichText text={shown} /> : <p className="row-text small muted">Loading…</p>}
            {isAdmin && loaded && (
              <button className="row row-button about-edit-btn" onClick={() => setDraft(shown)}>
                <span>Edit text</span>
                <Icon name="back" size={16} className="chevron" />
              </button>
            )}
          </>
        ) : (
          <div className="about-edit">
            <label className="sr-only" htmlFor="about-text">About the readings</label>
            <textarea
              id="about-text"
              rows={9}
              maxLength={ABOUT_MAX}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              autoFocus
            />
            <p className="muted small about-hint">
              Each line is a paragraph. Put ** around words to make them bold, like **AQI**. {draft.length}/{ABOUT_MAX}
            </p>
            <div className="btn-row">
              <button className="btn btn-primary btn-small" onClick={() => save(draft)} disabled={saving || !draft.trim()}>
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button className="btn btn-small" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
              {text != null && (
                <button className="btn btn-small" onClick={() => save('')} disabled={saving}>Use default text</button>
              )}
            </div>
          </div>
        )}
      </div>
      {isAdmin && draft == null && <p className="group-footer">Everyone sees this text. Only admins can change it.</p>}
    </section>
  );
}

const THEMES = [
  { key: 'system', label: 'System', icon: 'monitor' },
  { key: 'light', label: 'Light', icon: 'sun' },
  { key: 'dark', label: 'Dark', icon: 'moon' },
];

/** Admin status for the team; the login itself is a small link at the bottom of Settings. */
function AdminSection() {
  const { isAdmin, session, signOut } = useAdmin();
  const { toast } = useUi();
  const now = useNow(30000);
  const [security, setSecurity] = useState(null);
  useEffect(() => {
    if (isAdmin) api.adminSecurity().then(setSecurity).catch(() => {});
  }, [isAdmin]);
  if (!isAdmin) return null;
  const status = securityStatus(security);
  return (
    <section className="group">
      <h2 className="group-title">Admin</h2>
      <div className="group-body">
        <Link className="row row-link" to="/security">
          <span className="row-start">
            <span className={`shield ${status?.tone ?? 'info'}`}><Icon name={status?.tone === 'bad' ? 'lock' : 'shield'} size={16} /></span>
            Security
          </span>
          <span className="row-end muted">{status?.short ?? ''}<Icon name="chevron" size={16} /></span>
        </Link>
        <div className="row">
          <span>Logged in as admin</span>
          <span className="badge badge-brand">Admin</span>
        </div>
        <div className="row">
          <span>Sign-in ends</span>
          <span className="muted">in {fmtLeft(session.expires - now)}</span>
        </div>
        <button className="row row-button row-danger" onClick={() => { signOut(); toast('Logged out'); }}>Log out</button>
      </div>
      <p className="group-footer">
        Open a station and tap ⚙ to rename it, set its location and alert thresholds, or remove it. To add a station,
        flash the Ginhawa firmware onto it and switch it on: it joins by itself. Then set its location in its settings
        and it is named after the barangay there. Admin sign-ins end after 12 hours.
      </p>
    </section>
  );
}

/**
 * "Get the app": the Android app (APK download) on Android and computers; on iPhone, adding the
 * website to the home screen (Apple allows no app downloads outside the App Store). Hidden inside
 * the apps themselves.
 */
function InstallApp() {
  const { installed, canPrompt, ios, android, install } = useInstall();
  if (installed || isNativeApp) return null;
  if (!ios) {
    return (
      <section className="group">
        <h2 className="group-title">App</h2>
        <div className="group-body">
          <a className="row row-button install-btn" href={ANDROID_APP_URL}>
            <Icon name="download" size={18} /> Download the Android app
          </a>
          {android && canPrompt && (
            <button className="row row-button" onClick={install}>Or add this website to the home screen</button>
          )}
        </div>
        <p className="group-footer">
          {android
            ? 'Open the downloaded file to install it. If your phone asks, allow installing apps from your browser.'
            : 'Send this link to an Android phone to install the app. On iPhone, open this website in Safari and add it to the home screen.'}
        </p>
      </section>
    );
  }
  return (
    <section className="group">
      <h2 className="group-title">App</h2>
      <div className="group-body">
        <p className="row-text install-steps">
          In Safari, tap <b>Share</b> (under <b>•••</b> on newer iPhones), then <b>Add to Home Screen</b>.
        </p>
      </div>
      <p className="group-footer">Puts Ginhawa on your home screen. It opens full screen, like any other app.</p>
    </section>
  );
}

/** Where the app gets its data; the Android app can switch to another server address. */
function ServerRow() {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <div className="row-text">
        <ServerForm submitLabel="Save" onCancel={() => setEditing(false)} />
      </div>
    );
  }
  return (
    <div className="row">
      <span>Server</span>
      <span className="row-end">
        <span className="muted truncate">{serverLabel()}</span>
        {canChangeServer && <button className="link-btn" onClick={() => setEditing(true)}>Change</button>}
      </span>
    </div>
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

      <InstallApp />

      <AdminSection />

      <section className="group">
        <h2 className="group-title">Network</h2>
        <div className="group-body">
          <div className="row"><span>Stations</span><span className="muted">{devices?.length ?? '—'}</span></div>
          <ServerRow />
        </div>
      </section>

      <AboutReadings isAdmin={isAdmin} />

      {!isAdmin && (
        <p className="admin-link">
          <Link to="/admin">Admin login</Link>
        </p>
      )}
    </>
  );
}
