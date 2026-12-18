import { useEffect, useRef } from 'react';
import AqiRing from './AqiRing.jsx';
import Icon from './Icon.jsx';
import AqiTrend from './AqiTrend.jsx';
import {
  HEALTH_TIPS, METRICS, aqiLevel, fmtClock, fmtMetric, fmtTime, levelInfo, mainPollutant, overallAqi, timeAgo,
} from '../format.js';

/**
 * Station hero: the AQI ring (its colour is the category's), the category in words, the trend,
 * the main pollutant, the 24-hour AQI and the station's weather and status.
 * `state` is the station's data status from stationState() (live / delayed / offline).
 */
export function StationHero({ reading, day, state, lastSeen, now }) {
  const level = aqiLevel(reading?.aqi);
  const info = levelInfo(level);
  const main = mainPollutant(reading);
  const dayLevel = day ? aqiLevel(day.aqi) : null;
  return (
    <section className={`aqi-hero lvl-${level ?? 'none'}`} aria-label="Current air quality">
      <div className="aqi-hero-top">
        <AqiRing aqi={reading?.aqi} size={148} />
        <div className="aqi-hero-side">
          <span className="aqi-hero-eyebrow">Air right now</span>
          <div className="aqi-hero-cat">{info.label}</div>
          {state.key !== 'offline' && <AqiTrend reading={reading} />}
          {main && (
            <span className="aqi-hero-main">
              Main pollutant <b>{METRICS[main].label}</b> {fmtMetric(main, reading[main])} {METRICS[main].unit}
            </span>
          )}
        </div>
      </div>
      {day && (
        // The city's bulletin reports a daily AQI; this is the same averaging, over the last 24 hours.
        <div className={`aqi-hero-day lvl-${dayLevel ?? 'none'}`}>
          <span className="swatch" aria-hidden="true" />
          <span>
            24-hour AQI <b>{day.aqi}</b> {levelInfo(dayLevel).label}
            {day.hours < 18 && <span className="aqi-hero-note"> · from {day.hours} of 24 hours</span>}
          </span>
        </div>
      )}
      <div className="aqi-hero-weather">
        <span><Icon name="thermo" size={15} /> {fmtMetric('temperature', reading?.temperature)}°C</span>
        <span><Icon name="drop" size={15} /> {fmtMetric('humidity', reading?.humidity)}%</span>
        <span>
          <span className={`status-dot ${state.key}`} aria-hidden="true" /> {state.label} · {timeAgo(lastSeen, now)}
        </span>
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
        <span className="muted small">Hourly AQI (PM2.5 and PM10)</span>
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
