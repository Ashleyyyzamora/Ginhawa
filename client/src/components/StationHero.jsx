import { useEffect, useRef, useState } from 'react';
import { Sheet } from './ui.jsx';
import Icon from './Icon.jsx';
import AqiTrend from './AqiTrend.jsx';
import {
  AQI_BANDS, HEALTH_TIPS, METRICS, aqiLevel, fmtClock, fmtMetric, fmtTime, levelInfo, mainPollutant, metricCode, metricName,
  overallAqi, timeAgo,
} from '../format.js';

/**
 * Station hero: a glowing orb in the colour of the current AQI category with the number in it, the
 * category and its advice in words, the trend, the main pollutant, the 24-hour AQI and the station's
 * weather and status. The (i) button explains the AQI scale. `state` is from stationState().
 */
export function StationHero({ reading, day, state, lastSeen, now, landmark }) {
  const [about, setAbout] = useState(false);
  const level = aqiLevel(reading?.aqi);
  const info = levelInfo(level);
  const main = mainPollutant(reading);
  const dayLevel = day ? aqiLevel(day.aqi) : null;
  return (
    <section className={`orb-hero lvl-${level ?? 'none'}`} aria-label="Current air quality">
      <div className="orb-head">
        <div>
          <h2>Air right now</h2>
          <p className="muted small">{landmark || `${state.label} · updated ${timeAgo(lastSeen, now)}`}</p>
        </div>
        <button className="icon-btn icon-btn-soft" onClick={() => setAbout(true)} aria-label="About the air quality number">
          <Icon name="info" size={18} />
        </button>
      </div>
      {/* The orb opens the same explanation as the (i) button. */}
      <button
        type="button" className="orb" onClick={() => setAbout(true)}
        aria-label={`${reading?.aqi == null ? 'No air quality reading' : `Air quality ${reading.aqi}, ${info.label}`}. What does this number mean?`}
      >
        <span className="orb-num">{reading?.aqi ?? '—'}</span>
        <span className="orb-unit">Air quality <Icon name="info" size={13} /></span>
      </button>
      <p className="orb-text">
        <b>{info.label}.</b>{' '}
        {level != null && /^Air quality is/.test(info.advice) ? `${HEALTH_TIPS[level][0].text}.` : info.advice}
      </p>
      <div className="orb-meta">
        {state.key !== 'offline' && <AqiTrend reading={reading} />}
        {main && (
          <span>
            Main pollutant <b>{metricName(main)}</b> {fmtMetric(main, reading[main])} {METRICS[main].unit}
          </span>
        )}
      </div>
      {day && (
        // The city's bulletin reports a daily AQI; this is the same averaging, over the last 24 hours.
        <div className={`orb-day lvl-${dayLevel ?? 'none'}`}>
          <span className="swatch" aria-hidden="true" />
          <span>
            24-hour average <b>{day.aqi}</b> {levelInfo(dayLevel).label}
            {day.hours < 18 && <span className="muted"> · from {day.hours} of 24 hours</span>}
          </span>
        </div>
      )}
      <div className="orb-chips">
        <span><Icon name="thermo" size={15} /> {fmtMetric('temperature', reading?.temperature)}°C</span>
        <span><Icon name="drop" size={15} /> {fmtMetric('humidity', reading?.humidity)}%</span>
        <span><span className={`status-dot ${state.key}`} aria-hidden="true" /> {state.label} · {timeAgo(lastSeen, now)}</span>
      </div>
      {about && (
        <Sheet title="About the air quality number" onClose={() => setAbout(false)}>
          <p className="muted">
            One number for how clean the air is: the higher it is, the worse the air. It is the Air Quality Index (AQI) on
            the Philippine DENR scale, worked out from fine dust (PM2.5) and dust (PM10); the higher of the two is shown.
            Each category has its own colour.
          </p>
          <ul className="scale-list">
            {AQI_BANDS.map((b) => (
              <li key={b.level} className={`lvl-${b.level} ${b.level === level ? 'current' : ''}`}>
                <span className="swatch" aria-hidden="true" /> {b.from}–{b.to} {levelInfo(b.level).label}
                {b.level === level && <span className="muted small"> ← now</span>}
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </section>
  );
}

const BAR_NAMES = ['Good', 'Fair', 'Sensitive', 'Very unhealthy', 'Acutely unhealthy', 'Emergency'];

/** The six air quality (AQI) categories as colour bars; the current one stands tall. */
export function AqiBars({ aqi }) {
  const level = aqiLevel(aqi);
  return (
    <section className="card">
      <div className="section-head">
        <h2>Air quality scale</h2>
        <span className="muted small">{aqi == null ? 'No reading' : `Now ${aqi} · ${levelInfo(level).label}`}</span>
      </div>
      <div className="aqi-bars" role="img" aria-label={aqi == null ? 'Air quality scale, no reading' : `Air quality ${aqi} is in ${levelInfo(level).label}`}>
        {AQI_BANDS.map((b, i) => (
          <div key={b.level} className={`aqi-bar lvl-${b.level} ${b.level === level ? 'on' : ''}`}>
            <i />
            <span>{BAR_NAMES[i]}</span>
            <small>{b.from}–{b.to}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Each pollutant's own status in one row (Good / Fair / ...), like a nutrition breakdown. */
export function PollutantBreakdown({ reading }) {
  const items = ['pm25', 'pm10', 'voc_index', 'nox_index'].filter((m) => reading?.[m] != null);
  if (!items.length) return null;
  return (
    <section className="card">
      <div className="section-head">
        <h2>Pollutant breakdown</h2>
      </div>
      <div className="breakdown">
        {items.map((m) => {
          const lv = METRICS[m].level?.(reading[m]);
          const word = lv == null ? '—' : levelInfo(lv).short ?? levelInfo(lv).label;
          return (
            <div key={m} className={`lvl-${lv ?? 'none'}`}>
              <b><span className="swatch" aria-hidden="true" /> {word}</b>
              <span>{metricName(m)}</span>
              <small className="metric-code">{metricCode(m)}</small>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function HealthTips({ level }) {
  if (level == null) return null;
  return (
    <section className="card">
      <div className="section-head">
        <h2>Health recommendations</h2>
      </div>
      <p className="muted small">{levelInfo(level).advice}</p>
      <ul className="tips">
        {HEALTH_TIPS[level].map((t) => (
          <li key={t.text} className={`lvl-${level}`}>
            <span className="tip-icon"><Icon name={t.icon} size={20} /></span>
            <span>{t.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Scrollable strip of hourly PM2.5 AQI, newest on the right (like a weather app's hourly forecast). */
export function HourlyStrip({ points }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth;
  }, [points]);
  if (!points?.length) return null;
  return (
    <section className="card">
      <div className="section-head">
        <h2>Last 12 hours</h2>
        <span className="muted small">Air quality each hour</span>
      </div>
      <ol className="hourly" ref={ref}>
        {points.map((p, i) => {
          const aqi = overallAqi(p);
          const last = i === points.length - 1;
          return (
            <li key={p.t} className={`lvl-${aqiLevel(aqi) ?? 'none'}`}>
              <span className="hourly-time">{last ? 'This hr' : fmtTime(p.t).replace(':00', '')}</span>
              <span className="hourly-badge">{aqi ?? '—'}</span>
              <span className="hourly-pm">{p.pm25 == null ? '—' : p.pm25.toFixed(0)}<small> µg</small></span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Station health: location and when particles were last measured. */
export function StationStatus({ device, now }) {
  const r = device.latest;
  const hasFix = device.latitude != null && device.longitude != null;
  const items = [
    {
      icon: 'pin',
      label: 'Location',
      value: hasFix ? `${device.latitude.toFixed(4)}, ${device.longitude.toFixed(4)}` : 'Not set',
      sub: hasFix ? `Updated ${timeAgo(device.location_updated_at, now)}` : 'Not set yet (station settings)',
    },
    {
      icon: 'clock',
      ...(device.forecast
        ? {
            // The hour the values are for (sent by the data source); unknown for older readings.
            label: 'Data for',
            value: r?.source_time ? fmtClock(r.source_time, now) : '—',
            sub: `Hourly values · updated ${timeAgo(device.last_seen_at, now)}`,
          }
        : {
            label: 'Particles measured',
            value: r?.pm_recorded_at ? timeAgo(r.pm_recorded_at, now) : '—',
            sub: 'Every 5 minutes',
          }),
    },
  ];
  return (
    <section className="card">
      <div className="section-head">
        <h2>Station status</h2>
      </div>
      <div className="status-grid">
        {items.map((it) => (
          <div key={it.label} className="status-item">
            <span className="status-icon"><Icon name={it.icon} size={18} /></span>
            <div className="status-text">
              <span className="status-label">{it.label}</span>
              <strong className="truncate">{it.value}</strong>
              <span className="status-sub">{it.sub}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
