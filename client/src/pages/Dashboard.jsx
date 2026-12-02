import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAdmin } from '../auth.jsx';
import { useLive, useNow } from '../live.jsx';
import { ConnectionPill, PageHeader, ThemeToggle } from '../components/Layout.jsx';
import AqiScale from '../components/AqiScale.jsx';
import AqiTrend from '../components/AqiTrend.jsx';
import Icon from '../components/Icon.jsx';
import { usePageTint } from '../tint.js';
import {
  METRICS, aqiLevel, cardMetrics, dataTimeText, fmtClock, fmtMetric, indexStatus, isOnline, levelInfo, shownLandmark,
  stationState, timeAgo,
} from '../format.js';

const SORTS = [
  { key: 'worst', label: 'Worst air' },
  { key: 'name', label: 'A–Z' },
  { key: 'recent', label: 'Recent' },
];
const SORT_KEY = 'ginhawa.sort';

function readSort() {
  try {
    return localStorage.getItem(SORT_KEY) ?? 'worst';
  } catch {
    return 'worst';
  }
}

const byName = (a, b) => a.name.localeCompare(b.name) || (a.landmark ?? '').localeCompare(b.landmark ?? '');
const seenAt = (d) => (d.last_seen_at ? new Date(d.last_seen_at).getTime() : -Infinity);

const sorters = {
  // Highest AQI first; stations without an AQI go to the bottom.
  worst: (a, b) => (b.latest?.aqi ?? -1) - (a.latest?.aqi ?? -1) || byName(a, b),
  name: byName,
  // Newest data first; stations that never reported go to the bottom.
  recent: (a, b) => seenAt(b) - seenAt(a) || byName(a, b),
};

const Chevron = () => <Icon name="back" size={16} className="chevron" />;

function Overview({ devices, now, lastSyncAt, syncing }) {
  const online = devices.filter((d) => isOnline(d, now));
  const withAqi = online.filter((d) => d.latest?.aqi != null);
  const worst = [...withAqi].sort(sorters.worst)[0];
  const aqi = worst?.latest.aqi ?? null;
  const level = aqiLevel(aqi);
  const info = levelInfo(level);
  const alerts = devices.reduce((n, d) => n + d.open_alerts, 0);
  const anyReported = devices.some((d) => d.last_seen_at);
  const title = level != null ? info.label : anyReported ? 'No live readings' : 'No readings yet';
  const advice =
    level != null
      ? info.advice
      : anyReported
        ? 'No station is reporting right now. Check their power and connection.'
        : "Live air quality appears here once a station's sensor sends its first reading.";

  return (
    <section className={`card overview lvl-${level ?? 'none'}`} aria-label="Overview">
      <div className="overview-top">
        <div className="overview-main">
          <p className="overview-eyebrow">{withAqi.length > 1 ? 'Worst air right now' : 'Air right now'}</p>
          <h2 className="overview-title">{title}</h2>
          {worst && <AqiTrend reading={worst.latest} />}
        </div>
        {aqi != null && (
          <div className="overview-aqi">
            <span className="overview-aqi-num">{aqi}</span>
            <span className="overview-aqi-unit">AQI</span>
          </div>
        )}
      </div>
      {aqi != null && <AqiScale aqi={aqi} highlight even />}
      <p className="muted small overview-advice">{advice}</p>
      <dl className="overview-stats">
        <div>
          <dt>Online</dt>
          <dd>{online.length}<span className="muted">/{devices.length}</span></dd>
        </div>
        <div>
          <dt>Active alerts</dt>
          <dd className={alerts ? 'text-danger' : ''}>{alerts}</dd>
        </div>
        {/* Only useful when there is something to compare: shown once 2+ stations report. */}
        {withAqi.length > 1 && (
          <div className="overview-worst-row">
            <dt>Worst station</dt>
            <dd className="overview-worst">
              <Link to={`/devices/${worst.id}`}>
                <span className="truncate">{worst.name}</span>
                <span className="overview-worst-aqi">AQI {aqi}</span>
                <Chevron />
              </Link>
            </dd>
          </div>
        )}
      </dl>
      <p className="overview-sync muted">
        {syncing ? 'Updating…' : lastSyncAt ? `Last updated ${timeAgo(lastSyncAt, now)}` : 'Not updated yet'}
      </p>
    </section>
  );
}

/** One pollutant on a station card: name, value with its own unit, or N/A when not reported. */
function Pollutant({ metric, value }) {
  const m = METRICS[metric];
  const name = m.label.replace(' index', '');
  const status = metric === 'pm25' ? null : indexStatus(metric, value);
  return (
    <div className={`pollutant ${status ? `lvl-${m.level(value)} pollutant-flag` : ''}`}>
      <span className="pollutant-label">{name}</span>
      {value == null ? (
        <span className="pollutant-value pollutant-na" aria-label={`${name} not available`}>N/A</span>
      ) : (
        <span className="pollutant-value">
          <b>{fmtMetric(metric, value)}</b> <small>{m.unit || 'index'}</small>
        </span>
      )}
      {status && <span className="pollutant-status">{status}</span>}
    </div>
  );
}

function StationCard({ d, now }) {
  const state = stationState(d, now);
  const fresh = state.key === 'new'; // added, but its sensor has never reported
  const aqi = d.latest?.aqi ?? null;
  const level = aqiLevel(aqi);
  const info = levelInfo(level);
  const timeText = dataTimeText(d, now);
  const landmark = shownLandmark(d);
  return (
    <Link to={`/devices/${d.id}`} className={`station-card lvl-${level ?? 'none'} state-${state.key}`}>
      <div className="station-card-top">
        <div className="station-card-main">
          <div className="station-card-name">
            <span className="truncate">{d.name}</span>
            {d.open_alerts > 0 && (
              <span className="alert-chip" aria-label={`${d.open_alerts} active alerts`}>
                <Icon name="alert" size={13} /> {d.open_alerts}
              </span>
            )}
          </div>
          {landmark && <div className="station-card-sub truncate">{landmark}</div>}
          <div className="station-card-status">
            <span className={`status-dot ${state.key}`} aria-hidden="true" />
            {fresh ? 'Just added' : <><b>{state.label}</b> · updated {timeAgo(d.last_seen_at, now)}</>}
          </div>
        </div>
        {!fresh && (
          <div className="station-card-aqi">
            <span className="station-card-num">{aqi ?? '—'}</span>
            <span className="station-card-unit">AQI</span>
          </div>
        )}
      </div>
      {fresh ? (
        <div className="station-card-bottom">
          <span className="setup-hint">
            <Icon name="chip" size={16} /> Waiting for its first reading
          </span>
          <Chevron />
        </div>
      ) : (
        <>
          {timeText && <p className="station-card-source">{timeText}</p>}
          <div className="pollutants">
            {cardMetrics(d).map((m) => <Pollutant key={m} metric={m} value={d.latest?.[m] ?? null} />)}
          </div>
          <div className="station-card-bottom">
            <span className="level-pill">
              <span className="swatch" aria-hidden="true" /> {info.label}
            </span>
            {state.key !== 'offline' && <AqiTrend reading={d.latest} />}
            <Chevron />
          </div>
        </>
      )}
    </Link>
  );
}

function LoadError({ error, lastSyncAt, syncing, onRetry, now }) {
  return (
    <div className="card empty" role="alert">
      <Icon name="alert" size={36} />
      <h2>Couldn't load stations</h2>
      <p className="muted">{error}</p>
      <p className="muted small">
        Last successful update: {lastSyncAt ? `${fmtClock(lastSyncAt, now)} (${timeAgo(lastSyncAt, now)})` : 'none yet'}
      </p>
      <button className="btn btn-primary btn-small" onClick={onRetry} disabled={syncing}>
        <Icon name="refresh" size={16} /> {syncing ? 'Trying…' : 'Try again'}
      </button>
    </div>
  );
}

export default function Dashboard() {
  const { isAdmin } = useAdmin();
  const { devices, error, syncing, lastSyncAt, refreshAll } = useLive();
  const now = useNow();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(readSort);
  const searchRef = useRef(null);

  const changeSort = (key) => {
    setSort(key);
    try {
      localStorage.setItem(SORT_KEY, key);
    } catch {}
  };
  const clearSearch = () => {
    setQuery('');
    searchRef.current?.focus();
  };

  const visible = useMemo(() => {
    if (!devices) return null;
    const q = query.trim().toLowerCase();
    const match = (d) => !q || d.name.toLowerCase().includes(q) || (d.landmark ?? '').toLowerCase().includes(q);
    return devices.filter(match).sort(sorters[sort] ?? sorters.worst);
  }, [devices, query, sort]);

  // Background glow in the colour of the worst live air (the same AQI the summary card shows).
  const worstAqi = devices
    ? Math.max(-1, ...devices.filter((d) => isOnline(d, now) && d.latest?.aqi != null).map((d) => d.latest.aqi))
    : undefined;
  usePageTint(worstAqi === undefined ? undefined : worstAqi < 0 ? null : aqiLevel(worstAqi));

  return (
    <>
      <PageHeader
        title="Stations"
        subtitle="Live air quality in high-foot-traffic areas"
        action={
          <>
            <ConnectionPill />
            <ThemeToggle />
          </>
        }
      />

      {devices != null && error && (
        <div className="banner" role="alert">
          <Icon name="alert" size={18} />
          <span>
            Couldn't refresh.{lastSyncAt ? ` Showing data from ${fmtClock(lastSyncAt, now)}.` : ''}
          </span>
          <button className="banner-btn" onClick={refreshAll} disabled={syncing}>{syncing ? 'Trying…' : 'Retry'}</button>
        </div>
      )}

      {devices == null ? (
        error ? (
          <LoadError error={error} lastSyncAt={lastSyncAt} syncing={syncing} onRetry={refreshAll} now={now} />
        ) : (
          <div className="skeleton-list" aria-busy="true" aria-label="Loading stations">
            <div className="card skeleton skeleton-tall" />
            {[0, 1].map((i) => <div key={i} className="card skeleton" />)}
          </div>
        )
      ) : devices.length === 0 ? (
        <div className="card empty">
          <Icon name="chip" size={40} />
          <h2>No stations available</h2>
          <p className="muted">
            No station has been set up yet. Stations appear here by themselves as soon as a Ginhawa sensor is switched on.
          </p>
          {isAdmin && (
            <p className="muted small">
              Flash the Ginhawa firmware (with the team secret) onto a station and power it on. To try the app
              without hardware, run the simulator.
            </p>
          )}
        </div>
      ) : (
        <>
          <Overview devices={devices} now={now} lastSyncAt={lastSyncAt} syncing={syncing} />

          <div className="toolbar">
            <label className="search">
              <Icon name="search" size={18} />
              <input
                ref={searchRef}
                type="search"
                placeholder="Search barangay or landmark"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                aria-label="Search stations"
              />
              {query && (
                <button type="button" className="search-clear" onClick={clearSearch} aria-label="Clear search">
                  <Icon name="close" size={16} />
                </button>
              )}
            </label>
            <div className="chips" role="group" aria-label="Sort stations">
              {SORTS.map((s) => (
                <button key={s.key} className={`chip ${sort === s.key ? 'active' : ''}`} onClick={() => changeSort(s.key)} aria-pressed={sort === s.key}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="card empty">
              <Icon name="search" size={36} />
              <h2>No stations found</h2>
              <p className="muted">Nothing matches “{query.trim()}”. Try a barangay name or a landmark.</p>
              <button className="btn btn-small" onClick={clearSearch}>Clear search</button>
            </div>
          ) : (
            <ul className="device-list">
              {visible.map((d) => (
                <li key={d.id}>
                  <StationCard d={d} now={now} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
