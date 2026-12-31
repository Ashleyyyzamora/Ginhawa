import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, isNativeApp } from '../api.js';
import { useLive, useNow } from '../live.jsx';
import { PageHeader } from '../components/Layout.jsx';
import MetricTile from '../components/MetricTile.jsx';
import { HistoryChart, HourlyChart } from '../components/Charts.jsx';
import Icon from '../components/Icon.jsx';
import { AqiBars, HealthTips, HourlyStrip, PollutantBreakdown, StationHero, StationStatus } from '../components/StationHero.jsx';
import { Chooser, useUi } from '../components/ui.jsx';
import { usePageTint } from '../tint.js';
import {
  aqiLevel, duration, fmtDateTime, fmtMetric, fmtTime, metricName, metricTitle, rowsShown, shownLandmark, stationState, toShown,
} from '../format.js';

const RANGES = [
  { key: '1h', label: '1H', ms: 3600e3, bucket: 'raw' },
  { key: '24h', label: '24H', ms: 86400e3, bucket: 'auto' },
  { key: '7d', label: '7D', ms: 7 * 86400e3, bucket: 'auto' },
  { key: '30d', label: '30D', ms: 30 * 86400e3, bucket: 'auto' },
];

// Tabs and legends use plain names, with the standard code in brackets on the legend.
const VIEWS = [
  { key: 'pm', label: 'Dust', series: [{ key: 'pm25', label: 'Fine dust (PM2.5)', unit: 'µg/m³' }, { key: 'pm10', label: 'Dust (PM10)', unit: 'µg/m³' }], threshold: 'pm25_threshold', profile: 'pm25' },
  { key: 'voc', label: 'Fumes', series: [{ key: 'voc_index', label: 'Chemical fumes (VOC), 0–10' }], threshold: 'voc_threshold', digits: 1, profile: 'voc_index' },
  { key: 'nox', label: 'Exhaust', series: [{ key: 'nox_index', label: 'Exhaust gases (NOx), 0–10' }], threshold: 'nox_threshold', digits: 1, profile: 'nox_index' },
  { key: 'gas', label: 'NO₂\u00a0·\u00a0O₃', series: [{ key: 'no2', label: 'Nitrogen dioxide (NO₂)', unit: 'µg/m³' }, { key: 'o3', label: 'Ozone (O₃)', unit: 'µg/m³' }] },
  { key: 'co', label: 'CO', series: [{ key: 'co', label: 'Carbon monoxide (CO)', unit: 'µg/m³' }], digits: 0 },
  { key: 'temp', label: 'Temp', series: [{ key: 'temperature', label: 'Temperature', unit: '°C' }] },
  { key: 'rh', label: 'Humidity', series: [{ key: 'humidity', label: 'Humidity', unit: '%' }], digits: 0 },
];

const TILES = ['pm25', 'voc_index', 'nox_index', 'pm10', 'no2', 'co', 'o3', 'temperature', 'humidity'];
const MAIN = ['pm25', 'voc_index', 'nox_index'];

export default function DeviceDetail() {
  const { id } = useParams();
  const { devices, subscribe } = useLive();
  const { toast } = useUi();
  const device = devices?.find((d) => d.id === id);
  const now = useNow();
  // Background glow in this station's AQI colour (grey when it has no AQI yet).
  usePageTint(device ? aqiLevel(device.latest?.aqi) : undefined);
  const [reloadKey, setReloadKey] = useState(0); // bumped by pull-to-refresh

  const [range, setRange] = useState(RANGES[1]);
  const [view, setView] = useState(VIEWS[0]);
  const [points, setPoints] = useState(null);
  const [profile, setProfile] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [hourly, setHourly] = useState(null);
  const [choosing, setChoosing] = useState(false); // the CSV chooser is open

  useEffect(() => {
    setPoints(null);
    const from = new Date(Date.now() - range.ms).toISOString();
    api.readings(id, { from, bucket: range.bucket }).then((r) => setPoints(r.points)).catch(() => setPoints([]));
  }, [id, range, reloadKey]);

  useEffect(() => {
    api.hourlyProfile(id, 7).then((r) => setProfile(r.hours)).catch(() => setProfile([]));
    api.alerts({ device_id: id, limit: 5 }).then((r) => setAlerts(r.alerts)).catch(() => {});
  }, [id, reloadKey]);

  // Hourly strip: refreshed on load, pull-to-refresh, and at most every 5 minutes of live data.
  const hourlyAt = useRef(0);
  useEffect(() => {
    const load = () => {
      hourlyAt.current = Date.now();
      const from = new Date(Math.floor(Date.now() / 3600e3) * 3600e3 - 11 * 3600e3).toISOString();
      api.readings(id, { from, bucket: '1h' }).then((res) => setHourly(res.points)).catch(() => setHourly([]));
    };
    load();
    return subscribe((msg) => {
      if (msg.type === 'reading' && msg.deviceId === id && Date.now() - hourlyAt.current > 5 * 60e3) load();
    });
  }, [id, reloadKey, subscribe]);

  // Live: append new readings to the 1-hour chart and keep the alert list fresh.
  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type === 'refresh') setReloadKey((k) => k + 1);
        if (msg.type === 'reading' && msg.deviceId === id && range.key === '1h') {
          // Plot PM only where it was actually measured in this upload (not carried forward).
          const r = msg.reading;
          const measured = r.pm_recorded_at === r.recorded_at;
          const point = { ...r, t: r.recorded_at, ...(!measured && { pm25: null, pm10: null }) };
          setPoints((p) => (p ? [...p, point] : p));
        }
        if ((msg.type === 'alert' || msg.type === 'alert_resolved') && msg.alert.device_id === id) {
          setAlerts((list) => [msg.alert, ...list.filter((a) => a.id !== msg.alert.id)].slice(0, 5));
        }
      }),
    [subscribe, id, range.key],
  );

  // A station's very first reading: reload charts and history that were loaded while it was empty.
  const firstSeen = device?.last_seen_at != null;
  const wasSeen = useRef(firstSeen);
  useEffect(() => {
    if (firstSeen && !wasSeen.current) setReloadKey((k) => k + 1);
    wasSeen.current = firstSeen;
  }, [firstSeen]);

  const spanMs = useMemo(() => range.ms, [range]);

  // hourly: the average of each hour (to compare with hourly data such as CLENRO's), else every record.
  const exportCsv = async (hourly = false) => {
    try {
      const from = new Date(Date.now() - 30 * 86400e3).toISOString();
      const res = await api.exportCsv(id, hourly ? { from, bucket: '1h' } : { from });
      const url = URL.createObjectURL(await res.blob());
      const download = `${device.name}_${hourly ? 'hourly_averages' : 'readings'}.csv`;
      const a = Object.assign(document.createElement('a'), { href: url, download });
      a.click();
      URL.revokeObjectURL(url);
      toast('CSV downloaded');
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  };

  if (devices && !device) {
    return (
      <>
        <PageHeader title="Station not found" back="/" />
        <p className="muted">It may have been deleted.</p>
      </>
    );
  }
  if (!device) return <PageHeader title="Loading…" back="/" />;

  const r = device.latest;
  const state = stationState(device, now);
  // Chart tabs only for values this station reports (a forecast station has no VOC / NOx).
  const views = VIEWS.filter((v) => v.series.some((s) => r?.[s.key] != null));
  const shown = views.find((v) => v.key === view.key) ?? views[0] ?? view;

  return (
    <>
      <PageHeader
        title={device.name}
        back="/"
        action={
          device.can_manage ? (
            <Link to={`/devices/${id}/settings`} className="nav-btn" aria-label="Station settings">
              <Icon name="gear" />
            </Link>
          ) : (
            r?.recorded_at && (
              <span className="bar-stamp" aria-label="Latest reading">
                {fmtTime(r.recorded_at)}
                <br />
                {new Date(r.recorded_at).toLocaleDateString('en-PH', { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '.')}
              </span>
            )
          )
        }
      />

      {!device.last_seen_at ? (
        <section className="card connect-card">
          <span className="connect-icon"><Icon name="chip" size={28} /></span>
          <h2>Waiting for the first reading</h2>
          <p className="muted">
            This station joined on {fmtDateTime(device.created_at)}. Live air quality appears here within 5 minutes of
            its first upload.
          </p>
        </section>
      ) : (
      <>
      <StationHero reading={r} day={device.aqi_24h} state={state} lastSeen={device.last_seen_at} now={now} landmark={shownLandmark(device)} />

      <AqiBars aqi={r?.aqi} />

      <PollutantBreakdown reading={r} />

      <StationStatus device={device} now={now} />

      <HealthTips level={aqiLevel(r?.aqi)} />

      <HourlyStrip points={hourly} />

      <div className="section-label-row">
        <h2 className="section-label">Readings</h2>
        <span className="section-hint"><Icon name="info" size={14} /> Tap a reading to learn what it means</span>
      </div>
      <section className="tile-grid" aria-label="Latest readings">
        {TILES.filter((m) => r?.[m] != null).map((m) => (
          <MetricTile key={m} metric={m} value={r[m]} emphasis={MAIN.includes(m)} />
        ))}
      </section>

      <section className="card">
        <div className="section-head">
          <h2>History</h2>
          <div className="chips" role="group" aria-label="Time range">
            {RANGES.map((x) => (
              <button key={x.key} className={`chip ${x.key === range.key ? 'active' : ''}`} onClick={() => setRange(x)}>
                {x.label}
              </button>
            ))}
          </div>
        </div>
        <div className="segmented small" role="tablist" aria-label="Metric">
          {views.map((v) => (
            <button key={v.key} role="tab" aria-selected={v.key === shown.key} onClick={() => setView(v)}>{v.label}</button>
          ))}
        </div>
        {points == null ? (
          <div className="chart-empty muted">Loading…</div>
        ) : (
          <HistoryChart
            points={rowsShown(points)}
            series={shown.series}
            threshold={shown.threshold ? toShown(shown.threshold, device[shown.threshold]) : null}
            spanMs={spanMs}
            digits={shown.digits ?? 1}
          />
        )}
        {shown.threshold && shown.series.length === 1 && (
          <p className="muted small"><span className="legend-dash" /> Alert threshold: {toShown(shown.threshold, device[shown.threshold])}</p>
        )}
      </section>

      {shown.profile && (
        <section className="card">
          <div className="section-head">
            <h2>Busiest hours</h2>
            <span className="muted small">Average {metricName(shown.profile).toLowerCase()}, last 7 days</span>
          </div>
          {profile == null ? (
            <div className="chart-empty muted">Loading…</div>
          ) : profile.length === 0 ? (
            <div className="chart-empty muted">Not enough data yet.</div>
          ) : (
            <HourlyChart hours={rowsShown(profile)} metric={shown.profile} label={metricName(shown.profile)} digits={shown.digits ?? 1} />
          )}
        </section>
      )}

      <section className="card">
        <div className="section-head">
          <h2>Recent alerts</h2>
          <Link to="/alerts" className="link small">See all</Link>
        </div>
        {alerts.length === 0 ? (
          <p className="muted small">No alerts for this station.</p>
        ) : (
          <ul className="plain-list">
            {alerts.map((a) => (
              <li key={a.id} className="alert-row">
                <span className={`status-dot ${a.resolved_at ? 'off' : 'warn'}`} />
                <div>
                  <strong>{metricTitle(a.metric)}</strong> peaked at {fmtMetric(a.metric, a.peak_value)}
                  <div className="muted small">
                    {fmtDateTime(a.started_at)} · {a.resolved_at ? `lasted ${duration(a.started_at, a.resolved_at)}` : 'ongoing'}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card station-footer">
        <p className="muted small">Joined {fmtDateTime(device.created_at)}</p>
        {isNativeApp ? (
          // Android's in-app browser can't save downloads; the website can.
          <p className="muted small">To download the readings as a CSV file, open Ginhawa in a web browser.</p>
        ) : (
          <button className="btn btn-dark" onClick={() => setChoosing(true)}><Icon name="download" size={18} /> Download data</button>
        )}
      </section>
      {choosing && (
        <Chooser
          title="Download the data"
          subtitle="Last 30 days, as a CSV file for Excel"
          onClose={() => setChoosing(false)}
          options={[
            { label: 'Every reading', hint: 'one row every 5 minutes', onPick: () => exportCsv() },
            { label: 'Hourly averages', hint: 'to compare with hourly data', onPick: () => exportCsv(true) },
          ]}
        />
      )}
      {device.forecast && (
        // Required credit for the data licences; kept small, only on this station's page.
        <p className="muted small data-credit">
          Air-quality data: <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo.com</a> (CC BY 4.0)
          {device.data_credits?.includes('openweather') && (
            <>
              {' · '}<a href="https://openweathermap.org" target="_blank" rel="noreferrer">OpenWeather</a> (CC BY-SA 4.0)
            </>
          )}
        </p>
      )}
      </>
      )}
    </>
  );
}
