// Fallbacks for servers that don't send a station's own timing (offline_after_s, expected_interval_s):
// stations upload every 5 minutes and count as offline after 15 minutes of silence.
export const OFFLINE_AFTER_MS = 15 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
// A station is "Delayed" once an expected update is this late (one missed update, with some slack).
const DELAY_GRACE_MS = 30 * 1000;

// Philippine DENR Air Quality Index categories, with advice from the cautionary statements in the
// city's continuous ambient air quality bulletin (CLENRO).
export const LEVELS = [
  { label: 'Good', advice: 'Air quality is good.' },
  { label: 'Fair', advice: 'Air quality is fair.' },
  {
    label: 'Unhealthy for Sensitive Groups',
    short: 'Sensitive',
    advice: 'People with respiratory disease, such as asthma, should limit outdoor exertion.',
  },
  {
    label: 'Very Unhealthy',
    advice: 'Avoid heavy-traffic areas. People with heart or respiratory disease should stay indoors; postpone unnecessary trips.',
  },
  {
    label: 'Acutely Unhealthy',
    advice: 'Limit outdoor exertion. People with heart or respiratory disease should stay indoors; postpone unnecessary trips.',
  },
  { label: 'Emergency', advice: 'Everyone should stay indoors with windows and doors closed. Avoid all unnecessary travel.' },
];

export const levelInfo = (level) =>
  level == null ? { label: 'No data', short: 'No data', advice: 'Waiting for the sensor to report.' } : LEVELS[level];

export const vocLevel = (v) => (v == null ? null : v <= 150 ? 0 : v <= 250 ? 1 : v <= 400 ? 3 : 4);
export const noxLevel = (v) => (v == null ? null : v <= 20 ? 0 : v <= 150 ? 1 : v <= 300 ? 3 : 4);
// DENR breakpoints in µg/m³: PM2.5 from DAO 2020-14, PM10 as in the city's bulletin.
export const pm25Level = (v) =>
  v == null ? null : v <= 25 ? 0 : v <= 35 ? 1 : v <= 45 ? 2 : v <= 55 ? 3 : v <= 90 ? 4 : 5;
export const pm10Level = (v) =>
  v == null ? null : v < 55 ? 0 : v < 155 ? 1 : v < 255 ? 2 : v < 355 ? 3 : v < 425 ? 4 : 5;

// `name` is what people read (most don't know the codes); `label` is the standard code, shown small beside it.
// `chip` is a shorter name for tight rows. `about` is the plain-language explanation shown when a reading is tapped.
export const METRICS = {
  pm25: {
    name: 'Fine dust', label: 'PM2.5', unit: 'µg/m³', digits: 1, level: pm25Level, threshold: 'pm25_threshold',
    about: 'Tiny particles of dust, smoke and exhaust, about 30 times thinner than a hair (PM2.5). They go deep into the lungs, so they count most in the air quality number. In crowds they rise with vehicles, cooking and stirred-up dust.',
    scale: [[0, '0–25 Good'], [1, '25.1–35 Fair'], [2, '35.1–45 Sensitive groups'], [3, '45.1–55 Very unhealthy'], [4, '55.1–90 Acutely unhealthy'], [5, '90.1+ Emergency']],
  },
  pm10: {
    name: 'Dust', label: 'PM10', unit: 'µg/m³', digits: 1, level: pm10Level,
    scale: [[0, '0–54 Good'], [1, '55–154 Fair'], [2, '155–254 Sensitive groups'], [3, '255–354 Very unhealthy'], [4, '355–424 Acutely unhealthy'], [5, '425+ Emergency']],
    about: 'Bigger particles like road dust, pollen and construction dust (PM10). They mostly irritate the nose, throat and eyes.',
  },
  // VOC / NOx are shown on a 0–10 scale (see toShown below); their levels and scales use the sensor index.
  voc_index: {
    name: 'Chemical fumes', chip: 'Fumes', label: 'VOC', unit: '/10', digits: 1, level: vocLevel, threshold: 'voc_threshold',
    about: 'Fumes from fuel, paint, cleaning products, perfume and cooking (VOC, volatile organic compounds). Shown from 0 to 10: 2.0 is the normal level the sensor learned for this spot; above 2 means more fumes than usual.',
    scale: [[0, '0–3.0 Normal'], [1, '3.1–5.0 Elevated'], [3, '5.1–8.0 High'], [4, '8.1–10 Very high']],
  },
  nox_index: {
    name: 'Exhaust gases', chip: 'Exhaust', label: 'NOx', unit: '/10', digits: 1, level: noxLevel, threshold: 'nox_threshold',
    about: 'Gases from vehicle engines and burning (NOx, nitrogen oxides). Shown from 0 to 10: 0 is the normal level for this spot; higher values usually mean traffic or idling vehicles nearby.',
    scale: [[0, '0–0.4 Normal'], [1, '0.5–3.0 Elevated'], [3, '3.1–6.0 High'], [4, '6.1–10 Very high']],
  },
  // Gases below come from the Open-Meteo forecast station (the SEN55 sensor does not measure them).
  no2: {
    name: 'Nitrogen dioxide', chip: 'NO₂', label: 'NO₂', unit: 'µg/m³', digits: 1,
    about: 'A gas mostly from vehicle engines; the main part of exhaust gases (NOx). Hourly value for the area. WHO guideline: 25 µg/m³ averaged over a day.',
  },
  co: {
    name: 'Carbon monoxide', chip: 'CO', label: 'CO', unit: 'µg/m³', digits: 0,
    about: 'A gas from traffic and burning (cooking fires, trash). Hourly value for the area. WHO guideline: 4,000 µg/m³ (4 mg/m³) averaged over a day.',
  },
  o3: {
    name: 'Ozone', chip: 'O₃', label: 'O₃', unit: 'µg/m³', digits: 1,
    about: 'Ozone near the ground, formed when sunlight reacts with traffic pollution; usually highest in the afternoon. Hourly value for the area. WHO guideline: 100 µg/m³ averaged over 8 hours.',
  },
  temperature: {
    label: 'Temperature', unit: '°C', digits: 1,
    about: 'Air temperature at the sensor. Heat plus crowding makes pollution feel worse and can affect sensitive people.',
  },
  humidity: {
    label: 'Humidity', unit: '%', digits: 0,
    about: 'Relative humidity. Very humid air can make particle readings slightly higher and feels more stuffy.',
  },
};

/** Plain name of a reading ("Fine dust"); with `short`, the chip name for tight rows ("Fumes"). */
export const metricName = (metric, short) => {
  const m = METRICS[metric];
  return (short && m?.chip) || m?.name || m?.label || metric;
};
/** The standard code shown small beside the plain name ("PM2.5"), or null when the name is the code. */
export const metricCode = (metric) => {
  const m = METRICS[metric];
  return m?.name && m.label !== m.name ? m.label : null;
};
/** "Fine dust (PM2.5)": plain name with its code, for titles and alerts. */
export const metricTitle = (metric) => (metricCode(metric) ? `${metricName(metric)} (${metricCode(metric)})` : metricName(metric));

export const AQI_BANDS = [
  { level: 0, from: 0, to: 50 },
  { level: 1, from: 51, to: 100 },
  { level: 2, from: 101, to: 150 },
  { level: 3, from: 151, to: 200 },
  { level: 4, from: 201, to: 300 },
  { level: 5, from: 301, to: 500 },
];

export const fmt = (value, digits = 1) => (value == null ? '—' : Number(value).toFixed(digits));
// VOC and NOx: the SEN55 reports them as indices from 1 to 500 (normal VOC 100, normal NOx 1). People see
// them on a 0–10 scale, the numbering CLENRO uses: index ÷ 50, so normal VOC is 2.0 and normal NOx 0.0.
// Readings, thresholds and alerts stay in index units on the server; only what is shown is converted.
export const INDEX_PER_POINT = 50;
const ON_TEN = new Set(['voc_index', 'nox_index', 'voc_threshold', 'nox_threshold']);
/** A value as people see it (VOC / NOx on 0–10; everything else unchanged). */
export const toShown = (key, v) => (v == null || v === '' || !ON_TEN.has(key) ? v : Number(v) / INDEX_PER_POINT);
/** A value typed on the 0–10 scale back to the sensor index the server stores. */
export const fromShown = (key, v) => (!ON_TEN.has(key) ? v : Math.round(Number(v) * INDEX_PER_POINT * 100) / 100);
/** Rows (chart points, hourly averages) with their VOC / NOx values on the 0–10 scale. */
export const rowsShown = (rows) =>
  rows.map((r) => {
    const o = { ...r };
    for (const k of ['voc_index', 'nox_index']) if (o[k] != null) o[k] = toShown(k, o[k]);
    return o;
  });
export const fmtMetric = (metric, value) => fmt(toShown(metric, value), METRICS[metric]?.digits ?? 1);

/** Category level (0–5) of an AQI number. The category shown next to an AQI always comes from it. */
export const aqiLevel = (aqi) => (aqi == null ? null : (AQI_BANDS.find((b) => aqi <= b.to) ?? AQI_BANDS.at(-1)).level);

const offlineAfterMs = (device) => (device.offline_after_s ? device.offline_after_s * 1000 : OFFLINE_AFTER_MS);

export const isOnline = (device, now = Date.now()) =>
  Boolean(device.last_seen_at) && now - new Date(device.last_seen_at).getTime() < offlineAfterMs(device);

/**
 * How current a station's data is, from when the server last received data for it:
 * live (on time), delayed (an update is overdue), offline (silent past the offline limit) or new.
 */
export function stationState(device, now = Date.now()) {
  if (!device.last_seen_at) return { key: 'new', label: 'Waiting for first reading' };
  const age = now - new Date(device.last_seen_at).getTime();
  const interval = device.expected_interval_s ? device.expected_interval_s * 1000 : DEFAULT_INTERVAL_MS;
  if (age >= offlineAfterMs(device)) return { key: 'offline', label: 'Offline' };
  if (age > interval + DELAY_GRACE_MS) return { key: 'delayed', label: 'Delayed' };
  return { key: 'live', label: 'Live' };
}

// The landmark the server gives the reference (Open-Meteo) station; the app doesn't show it.
export const FORECAST_LANDMARK = 'Open-Meteo forecast data';
export const shownLandmark = (device) => (device.landmark === FORECAST_LANDMARK ? null : device.landmark);

/**
 * The time a station's numbers apply to, as shown on its card: "Measured 2:14 PM" for sensors,
 * "Hourly data for 2:00 PM" for the reference station (its values are hourly). Null when unknown.
 */
export function dataTimeText(device, now = Date.now()) {
  const r = device.latest;
  if (device.forecast) return r?.source_time ? `Hourly data for ${fmtClock(r.source_time, now)}` : 'Hourly data';
  const t = r?.pm_recorded_at ?? r?.recorded_at;
  return t ? `Measured ${fmtClock(t, now)}` : null;
}

/** Three pollutants per card, fixed per source so a gap really means a missing value. */
export const cardMetrics = (device) => (device.forecast ? ['pm25', 'pm10', 'no2'] : ['pm25', 'voc_index', 'nox_index']);

/** Clock time today ("2:00 PM"), with the date for other days ("Dec 1, 2:00 PM"). */
/**
 * Words for a reading's AQI trend (sent by the server as { change, since }): how much the AQI
 * moved since about an hour before. Higher AQI means worse air. Null when there is nothing to compare.
 */
export function trendInfo(reading) {
  const t = reading?.trend;
  if (!t) return null;
  // The data time of the latest reading: its hour for hourly data, else when particles were measured.
  const latestAt = new Date(reading.source_time ?? reading.pm_recorded_at ?? reading.recorded_at);
  const hourly = (latestAt - new Date(t.since)) / 60000 <= 75;
  const when = hourly ? 'in the last hour' : `since ${fmtTime(t.since)}`;
  const n = Math.abs(t.change);
  if (t.change > 0) return { dir: 'up', text: `Up ${n} ${when}` };
  if (t.change < 0) return { dir: 'down', text: `Down ${n} ${when}` };
  return { dir: 'same', text: hourly ? 'Same as an hour ago' : `No change since ${fmtTime(t.since)}` };
}

export function fmtClock(date, now = Date.now()) {
  const d = new Date(date);
  return d.toDateString() === new Date(now).toDateString() ? fmtTime(d) : fmtDateTime(d);
}

/** Word for a VOC / NOx index level from its scale ("Elevated", "High"…), or null when normal. */
export function indexStatus(metric, value) {
  const m = METRICS[metric];
  const level = m?.level?.(value);
  if (!level || !m.scale) return null;
  const entry = m.scale.find(([l]) => l === level);
  return entry ? entry[1].replace(/^[\d.–+\s]+/, '') : null;
}

export function timeAgo(date, now = Date.now()) {
  if (!date) return 'never';
  const s = Math.max(0, Math.round((now - new Date(date).getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function duration(from, to = Date.now()) {
  const m = Math.round((new Date(to) - new Date(from)) / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d`;
}

export const fmtTime = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const fmtDateTime = (d) =>
  new Date(d).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Same DENR breakpoints the server uses (server/src/aqi.js); needed for the hourly AQI strip.
const PM25_BREAKPOINTS = [
  [0.0, 25.0, 0, 50],
  [25.1, 35.0, 51, 100],
  [35.1, 45.0, 101, 150],
  [45.1, 55.0, 151, 200],
  [55.1, 90.0, 201, 300],
  [90.1, 500.0, 301, 500],
];
const PM10_BREAKPOINTS = [
  [0, 54, 0, 50],
  [55, 154, 51, 100],
  [155, 254, 101, 150],
  [255, 354, 151, 200],
  [355, 424, 201, 300],
  [425, 604, 301, 500],
];
function toIndex(c, table) {
  if (c > table[table.length - 1][1]) return 500;
  for (const [cLo, cHi, iLo, iHi] of table) {
    if (c <= cHi) return Math.round(((iHi - iLo) / (cHi - cLo)) * (Math.max(c, cLo) - cLo) + iLo);
  }
  return 500;
}
export const pm25ToAqi = (v) => (v == null || Number.isNaN(v) ? null : toIndex(Math.max(0, Math.floor(v * 10) / 10), PM25_BREAKPOINTS));
export const pm10ToAqi = (v) => (v == null || Number.isNaN(v) ? null : toIndex(Math.max(0, Math.floor(v)), PM10_BREAKPOINTS));
/** Overall AQI: the higher of the PM2.5 and PM10 indices, as in the city's bulletin. */
export function overallAqi(r) {
  const values = [pm25ToAqi(r?.pm25), pm10ToAqi(r?.pm10)].filter((v) => v != null);
  return values.length ? Math.max(...values) : null;
}

/** Which pollutant is driving the overall level right now. */
export function mainPollutant(r) {
  if (!r) return null;
  const candidates = [
    ['pm25', pm25Level(r.pm25)],
    ['pm10', pm10Level(r.pm10)],
    ['voc_index', vocLevel(r.voc_index)],
    ['nox_index', noxLevel(r.nox_index)],
  ].filter(([, l]) => l != null);
  if (!candidates.length) return null;
  return candidates.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** Health recommendations for each level, following the DENR cautionary statements. */
export const HEALTH_TIPS = [
  [
    { icon: 'activity', text: 'Good time to be here or walk around' },
    { icon: 'window', text: 'Open windows to let fresh air in' },
  ],
  [
    { icon: 'activity', text: 'Fine for most activities' },
    { icon: 'window', text: 'Ventilate during quieter hours' },
  ],
  [
    { icon: 'activity', text: 'People with asthma or other respiratory disease should limit outdoor exertion' },
    { icon: 'mask', text: 'Sensitive people may wear a mask' },
  ],
  [
    { icon: 'avoid', text: 'Avoid heavy-traffic areas' },
    { icon: 'home', text: 'People with heart or respiratory disease should stay indoors' },
    { icon: 'activity', text: 'Postpone unnecessary trips' },
  ],
  [
    { icon: 'activity', text: 'Limit outdoor exertion' },
    { icon: 'home', text: 'People with heart or respiratory disease should stay indoors' },
    { icon: 'avoid', text: 'Postpone unnecessary trips' },
  ],
  [
    { icon: 'home', text: 'Stay indoors with windows and doors closed' },
    { icon: 'avoid', text: 'Avoid all unnecessary travel' },
    { icon: 'mask', text: 'N95 mask if you must go out' },
  ],
];

/** Where a value sits on a metric's scale (0..1) for the small gauges on reading tiles. */
export const GAUGE_MAX = {
  pm25: 150, pm10: 250, voc_index: 500, nox_index: 500,
  no2: 200, co: 10000, o3: 240, temperature: 45, humidity: 100,
};
