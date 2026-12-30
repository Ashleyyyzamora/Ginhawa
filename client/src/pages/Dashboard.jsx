import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAdmin } from '../auth.jsx';
import { useLive, useNow } from '../live.jsx';
import { ConnectionPill, PageHeader, ThemeToggle } from '../components/Layout.jsx';
import AqiTrend from '../components/AqiTrend.jsx';
import Icon from '../components/Icon.jsx';
import { usePageTint } from '../tint.js';
import { coverage, distanceText, useUserLocation, withDistances } from '../nearby.js';
import {
  AQI_BANDS, METRICS, aqiLevel, cardMetrics, dataTimeText, fmtClock, fmtMetric, indexStatus, isOnline, levelInfo,
  metricName, metricTitle, shownLandmark, stationState, timeAgo,
} from '../format.js';

const SORTS = [
  { key: 'worst', label: 'Worst air' },
  { key: 'name', label: 'A–Z' },
  { key: 'recent', label: 'Recent' },
];
const NEAR_SORT = { key: 'near', label: 'Nearest' }; // shown once the phone's location is known
const SORT_KEY = 'ginhawa.sort';

// The sort the person chose last, or null: then the list starts with the nearest stations when the location is
// known, and with the worst air otherwise.
function readSort() {
  try {
    return localStorage.getItem(SORT_KEY);
  } catch {
    return null;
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
  // Closest to the phone first; stations without a location go to the bottom.
  near: (a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity) || byName(a, b),
};

const fromYou = (km) => distanceText(km).replace(' away', ' from you');

/**
 * Under the ring: how far the station in the ring is from the person, and what that distance means for its
 * reading; or a button to use the phone's location when it is not known.
 */
function NearNote({ d, nearestId, loc }) {
  if (loc.status === 'unsupported') return null;
  if (loc.status === 'asking') {
    return <p className="near-note"><Icon name="pin" size={14} /> Finding the station nearest to you…</p>;
  }
  if (loc.status === 'ok') {
    if (d.distance_km == null) return d.forecast ? null : <p className="near-note"><Icon name="pin" size={14} /> This station has no location yet</p>;
    if (d.id !== nearestId) return <p className="near-note"><Icon name="pin" size={14} /> {fromYou(d.distance_km)}</p>;
    const c = coverage(d.distance_km);
    return (
      <div className={`near-note cov-${c.key}`}>
        <p><Icon name="pin" size={14} /> <b>{c.title}</b> · {distanceText(d.distance_km)}</p>
        <p className="near-sub">{c.note}</p>
      </div>
    );
  }
  const why = loc.status === 'denied'
    ? loc.native
      ? 'Location is off for GINHAWA. Allow it in your phone’s settings to see the station nearest to you.'
      : 'Location is off for this site. Allow it to see the station nearest to you.'
    : 'Couldn’t find your location. Showing the worst air first.';
  return (
    <div className="near-note">
      <button type="button" className="near-btn" onClick={loc.locate}><Icon name="pin" size={14} /> Use my location</button>
      <p className="near-sub">{why}</p>
    </div>
  );
}

const Chevron = () => <Icon name="back" size={16} className="chevron" />;

// "GINHAWA Station 2" -> "S2", "Demo 24h" -> "D2": a short code for the station picker.
function shortCode(name) {
  const words = name.split(/\s+/).filter((w) => !/^ginhawa$/i.test(w));
  const num = words.findIndex((w) => /^\d/.test(w));
  if (num > 0) return (words[num - 1][0] + words[num].match(/^\d+/)[0]).toUpperCase().slice(0, 3);
  return words.slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

function greeting(now) {
  const h = Number(new Date(now).toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Manila' })) % 24;
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

const SWEEP = 300; // degrees of the ring used by the AQI arc
function ringArc(aqi) {
  if (aqi == null) return 0;
  const v = Math.min(aqi, 500);
  const level = aqiLevel(v);
  const band = AQI_BANDS[level];
  return Math.min(1, (level + (v - band.from) / (band.to - band.from + 1)) / AQI_BANDS.length);
}

/**
 * The glass ring in the teal header: one station's AQI (the station nearest to the person first, or the worst
 * live air when the location is not known), with a picker to see the others. Swipe the ring or tap a station's
 * circle; tap the ring to open the station.
 */
function HomeRing({ stations, now, nearestId, loc }) {
  const [picked, setPicked] = useState(null);
  const touch = useRef(null);
  if (!stations.length) return null;
  const index = Math.max(0, stations.findIndex((d) => d.id === picked));
  const d = stations[index];
  const online = isOnline(d, now);
  const aqi = online ? d.latest?.aqi ?? null : null;
  const level = aqiLevel(aqi);
  const pos = ringArc(aqi);
  const r = 46;
  const c = 2 * Math.PI * r;
  const go = (step) => setPicked(stations[(index + step + stations.length) % stations.length].id);
  const knob = ((-SWEEP / 2 + pos * SWEEP - 90) * Math.PI) / 180;
  return (
    <>
      <div
        className="ring-stage"
        onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          const dx = e.changedTouches[0].clientX - (touch.current ?? e.changedTouches[0].clientX);
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
          touch.current = null;
        }}
      >
        <Link to={`/devices/${d.id}`} className={`glass-ring lvl-${level ?? 'none'}`} aria-label={`${d.name}: ${aqi == null ? 'no live reading' : `air quality ${aqi}, ${levelInfo(level).label}`}. Open the station.`}>
          <svg className="glass-ring-svg" viewBox="0 0 100 100" aria-hidden="true">
            <circle className="glass-ring-track" cx="50" cy="50" r={r} strokeDasharray={`${(SWEEP / 360) * c} ${c}`} transform={`rotate(${90 + (360 - SWEEP) / 2} 50 50)`} />
            {aqi != null && (
              <>
                <circle key={d.id} className="glass-ring-arc" cx="50" cy="50" r={r} pathLength="1" strokeDasharray={`${Math.max(0.01, (pos * SWEEP) / 360)} 1`}
                  transform={`rotate(${90 + (360 - SWEEP) / 2} 50 50)`} />
                <circle className="glass-ring-knob" cx={50 + r * Math.cos(knob)} cy={50 + r * Math.sin(knob)} r="2.6" />
              </>
            )}
          </svg>
          <span className="glass-ring-icon"><Icon name="wind" size={20} /></span>
          <span className="glass-ring-label">{d.name}</span>
          <span className="glass-ring-num">{aqi ?? '—'}</span>
          <span className="glass-ring-sub">
            {aqi == null ? (d.last_seen_at ? 'No live reading' : 'Waiting for data') : <><span className="swatch" aria-hidden="true" /> Air quality · {levelInfo(level).short ?? levelInfo(level).label}</>}
          </span>
          {stations.length > 1 && (
            <span className="glass-ring-dots" aria-hidden="true">
              {stations.map((x, i) => <i key={x.id} className={i === index ? 'on' : ''} />)}
            </span>
          )}
        </Link>
      </div>
      <NearNote d={d} nearestId={nearestId} loc={loc} />
      {stations.length > 1 && (
        <div className="station-picker" role="tablist" aria-label="Station in the ring">
          {stations.map((x) => {
            const lv = isOnline(x, now) ? aqiLevel(x.latest?.aqi) : null;
            return (
              <button key={x.id} role="tab" aria-selected={x.id === d.id} aria-label={x.name}
                className={`pick lvl-${lv ?? 'none'} ${x.id === d.id ? 'on' : ''}`} onClick={() => setPicked(x.id)}>
                {shortCode(x.name)}
                <i aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

/** "Today" at the top of the white sheet: stations online, alerts, last update. */
function Today({ devices, now, lastSyncAt, syncing, onRefresh }) {
  const online = devices.filter((d) => isOnline(d, now)).length;
  const alerts = devices.reduce((n, d) => n + d.open_alerts, 0);
  const date = new Date(now).toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Manila' });
  return (
    <section className="today" aria-label="Today">
      <div>
        <h2>Today, {date}</h2>
        <p className="muted small">
          {online}/{devices.length} online · <span className={alerts ? 'text-danger' : ''}>{alerts} active alert{alerts === 1 ? '' : 's'}</span> ·{' '}
          {syncing ? 'updating…' : lastSyncAt ? `updated ${timeAgo(lastSyncAt, now)}` : 'not updated yet'}
        </p>
      </div>
      <button className="icon-btn" onClick={onRefresh} disabled={syncing} aria-label="Refresh"><Icon name="refresh" size={18} /></button>
    </section>
  );
}

/** One gas or particle value on a station row, by its plain name; elevated fumes / exhaust get their status word. */
function Gas({ metric, value }) {
  const m = METRICS[metric];
  const name = metricName(metric, true);
  const status = metric === 'pm25' ? null : indexStatus(metric, value);
  return (
    <span className={`gas ${status ? `lvl-${m.level(value)} gas-flag` : ''}`} title={metricTitle(metric)}>
      {name} <b>{value == null ? 'N/A' : fmtMetric(metric, value)}</b>
      {status && <em> {status}</em>}
    </span>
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
      <div className="station-card-main">
        <div className="station-card-name">
          <span className="truncate">{d.name}</span>
          {d.open_alerts > 0 && (
            <span className="alert-chip" aria-label={`${d.open_alerts} active alerts`}>
              <Icon name="alert" size={12} /> {d.open_alerts}
            </span>
          )}
        </div>
        {(landmark || d.distance_km != null) && (
          <div className="station-card-sub truncate">{[landmark, d.distance_km != null && distanceText(d.distance_km)].filter(Boolean).join(' · ')}</div>
        )}
        {fresh ? (
          <span className="setup-hint"><Icon name="chip" size={15} /> Waiting for its first reading</span>
        ) : (
          <>
            <div className="gases">
              {cardMetrics(d).map((m) => <Gas key={m} metric={m} value={d.latest?.[m] ?? null} />)}
            </div>
            <div className="station-card-status">
              <span className={`status-dot ${state.key}`} aria-hidden="true" />
              <b>{state.label}</b> · {timeText || `updated ${timeAgo(d.last_seen_at, now)}`}
            </div>
            <div className="station-card-level">
              <span className="level-word"><span className="swatch" aria-hidden="true" /> Air quality: {info.label}</span>
              {state.key !== 'offline' && <AqiTrend reading={d.latest} />}
            </div>
          </>
        )}
      </div>
      {!fresh && (
        // The number only: the row beside it says "Air quality: Good".
        <div className="station-card-aqi" aria-label={`Air quality ${aqi ?? 'not available'}, ${info.label}`}>
          <b>{aqi ?? '—'}</b>
        </div>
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
  const [chosenSort, setSort] = useState(readSort);
  const searchRef = useRef(null);
  const loc = useUserLocation();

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

  // Each station with its distance from the phone (worked out here; the location never leaves the phone).
  const { list: stations, nearest } = useMemo(
    () => withDistances(devices, loc.here, (d) => isOnline(d, Date.now())),
    [devices, loc.here],
  );
  const sorts = nearest ? [NEAR_SORT, ...SORTS] : SORTS;
  const sort = sorts.some((s) => s.key === chosenSort) ? chosenSort : nearest ? 'near' : 'worst';

  const visible = useMemo(() => {
    if (!stations) return null;
    const q = query.trim().toLowerCase();
    const match = (d) => !q || d.name.toLowerCase().includes(q) || (d.landmark ?? '').toLowerCase().includes(q);
    return stations.filter(match).sort(sorters[sort] ?? sorters.worst);
  }, [stations, query, sort]);

  // The ring starts on the station nearest to the person (like a weather app on "your location"), then the
  // others by worst live air; without a location it starts on the worst live air.
  const ringStations = useMemo(() => {
    if (!stations) return [];
    const worstFirst = [...stations].sort((a, b) => (isOnline(b, now) ? b.latest?.aqi ?? -1 : -1) - (isOnline(a, now) ? a.latest?.aqi ?? -1 : -1) || byName(a, b));
    return nearest ? [nearest, ...worstFirst.filter((d) => d.id !== nearest.id)] : worstFirst;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stations, nearest]);

  // Background glow in the colour of the worst live air (the same AQI the summary card shows).
  const worstAqi = devices
    ? Math.max(-1, ...devices.filter((d) => isOnline(d, now) && d.latest?.aqi != null).map((d) => d.latest.aqi))
    : undefined;
  usePageTint(worstAqi === undefined ? undefined : worstAqi < 0 ? null : aqiLevel(worstAqi));

  return (
    <>
      <PageHeader
        title={greeting(now)}
        barTitle="Stations"
        subtitle="Live air quality in high-foot-traffic areas"
        brand
        action={
          <>
            <ConnectionPill />
            <ThemeToggle />
          </>
        }
      >
        {devices?.length > 0 && <HomeRing stations={ringStations} now={now} nearestId={nearest?.id} loc={loc} />}
      </PageHeader>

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
          <Today devices={devices} now={now} lastSyncAt={lastSyncAt} syncing={syncing} onRefresh={refreshAll} />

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
              {sorts.map((s) => (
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
