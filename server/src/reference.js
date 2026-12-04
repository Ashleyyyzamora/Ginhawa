import { query } from './db.js';
import { generateDeviceKey, hashDeviceKey } from './auth.js';
import { placeName } from './geocode.js';
import { ingestReadings } from './readings.js';
import { REFERENCE_CHIP, uniqueName } from './stations.js';

// Air quality from forecast models, shown as one station so the app has real local data before the
// first sensor is installed: Open-Meteo (CC BY 4.0, open-meteo.com) and, when a key is set, OpenWeather's
// Air Pollution API (CC BY-SA 4.0, openweathermap.org). With both, each value is their average (two
// models together are usually closer than either one alone); if one source fails, the other is used
// alone. It reports PM2.5, PM10, NO₂, CO, O₃, temperature and humidity (weather from Open-Meteo); the
// SEN55-only values (PM1, PM4, VOC and NOx index) stay empty.
const LANDMARK = 'Open-Meteo forecast data'; // marks the station; the app doesn't show it
const BACKFILL_HOURS = 48;
const AIR = 'pm2_5,pm10,nitrogen_dioxide,carbon_monoxide,ozone';
const AIR_KEYS = ['pm25', 'pm10', 'no2', 'co', 'o3'];
// Source field names -> reading columns (all values in µg/m³).
const OPEN_METEO = { pm25: 'pm2_5', pm10: 'pm10', no2: 'nitrogen_dioxide', co: 'carbon_monoxide', o3: 'ozone' };
const OPEN_WEATHER = { pm25: 'pm2_5', pm10: 'pm10', no2: 'no2', co: 'co', o3: 'o3' };

const round = (v, digits = 1) => (v == null ? null : Number(v.toFixed(digits)));

// One source's air values (index `i` into hourly arrays, or a single object when `i` is omitted).
const valuesFrom = (src, names, i) =>
  Object.fromEntries(AIR_KEYS.map((k) => {
    const v = i == null ? src?.[names[k]] : src?.[names[k]]?.[i];
    return [k, Number.isFinite(v) ? v : null];
  }));

// Average of the sources that have each value, rounded as stored (CO in whole µg/m³).
function blend(...sources) {
  return Object.fromEntries(AIR_KEYS.map((k) => {
    const vals = sources.map((src) => src?.[k]).filter((v) => v != null);
    const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    return [k, round(avg, k === 'co' ? 0 : 1)];
  }));
}

const toHour = (unix) => Math.round(unix / 3600) * 3600;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/**
 * Feeds one station from the forecasts: the last 48 hours when it is new, then the current values
 * every `intervalMs` (shorter than the server's offline timeout, so the station shows as online).
 */
export function createReferenceFeed({
  realtime, latitude, longitude, name, airQualityUrl, weatherUrl, intervalMs, openWeatherKey = '', openWeatherUrl,
}) {
  const where = `latitude=${latitude}&longitude=${longitude}`;
  const owWhere = `lat=${latitude}&lon=${longitude}&appid=${encodeURIComponent(openWeatherKey)}`;

  // A failing source is logged once (not every few minutes, e.g. while a new key isn't active yet).
  const lastError = new Map();
  async function attempt(what, promise) {
    try {
      const value = await promise;
      if (lastError.delete(what)) console.log(`Reference station: ${what} is working again`);
      return value;
    } catch (err) {
      if (lastError.get(what) !== err.message) console.error(`Reference station: ${what} failed: ${err.message}`);
      lastError.set(what, err.message);
      return null;
    }
  }

  async function ensureStation() {
    const { rows: blocked } = await query('SELECT 1 FROM blocked_chips WHERE chip_id = $1', [REFERENCE_CHIP]);
    if (blocked.length) return null; // removed and blocked in the app: stay away
    let { rows } = await query('SELECT * FROM devices WHERE chip_id = $1', [REFERENCE_CHIP]);
    if (rows[0]) {
      await query('UPDATE devices SET latitude = $2, longitude = $3 WHERE id = $1', [rows[0].id, latitude, longitude]);
      return { device: rows[0], created: false };
    }
    let stationName = name;
    if (!stationName) stationName = (await placeName(latitude, longitude))?.name ?? 'Reference station';
    stationName = await uniqueName(stationName, LANDMARK);
    ({ rows } = await query(
      `INSERT INTO devices (chip_id, name, landmark, api_key_hash, latitude, longitude, location_updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING *`,
      [REFERENCE_CHIP, stationName, LANDMARK, hashDeviceKey(generateDeviceKey()), latitude, longitude],
    ));
    realtime.broadcast({ type: 'device_created', deviceId: rows[0].id });
    return { device: rows[0], created: true };
  }

  async function history() {
    const now = Date.now() / 1000;
    const from = now - BACKFILL_HOURS * 3600;
    const past = `${where}&past_days=2&forecast_days=1&timeformat=unixtime`;
    const [aq, wx, ow] = await Promise.all([
      attempt('Open-Meteo history', getJson(`${airQualityUrl}?${past}&hourly=${AIR}`)),
      attempt('Open-Meteo weather history', getJson(`${weatherUrl}?${past}&hourly=temperature_2m,relative_humidity_2m`)),
      openWeatherKey &&
        attempt('OpenWeather history',
          getJson(`${openWeatherUrl}/history?${owWhere}&start=${Math.floor(from)}&end=${Math.floor(now)}`)),
    ]);
    const om = new Map((aq?.hourly?.time ?? []).map((t, i) => [t, valuesFrom(aq.hourly, OPEN_METEO, i)]));
    const owAt = new Map((ow?.list ?? []).map((e) => [toHour(e.dt), valuesFrom(e.components, OPEN_WEATHER)]));
    const weather = new Map((wx?.hourly?.time ?? []).map((t, i) => [t, i]));
    const hours = [...new Set([...om.keys(), ...owAt.keys()])].sort((a, b) => a - b);
    const readings = [];
    for (const t of hours) {
      if (t > now || t < from) continue;
      const air = blend(om.get(t), owAt.get(t));
      if (air.pm25 == null) continue;
      const w = weather.get(t);
      readings.push({
        recorded_at: new Date(t * 1000).toISOString(),
        source_time: new Date(t * 1000).toISOString(),
        ...air,
        temperature: w == null ? null : round(wx.hourly.temperature_2m?.[w]),
        humidity: w == null ? null : round(wx.hourly.relative_humidity_2m?.[w], 0),
      });
    }
    return readings;
  }

  async function current() {
    const [aq, wx, ow] = await Promise.all([
      attempt('Open-Meteo', getJson(`${airQualityUrl}?${where}&current=${AIR}&timeformat=unixtime`)),
      attempt('Open-Meteo weather', getJson(`${weatherUrl}?${where}&current=temperature_2m,relative_humidity_2m`)),
      openWeatherKey && attempt('OpenWeather', getJson(`${openWeatherUrl}?${owWhere}`)),
    ]);
    const owNow = ow?.list?.[0];
    const air = blend(aq?.current && valuesFrom(aq.current, OPEN_METEO), owNow && valuesFrom(owNow.components, OPEN_WEATHER));
    if (air.pm25 == null) throw new Error('no PM2.5 value from the forecast sources');
    // The forecast hour these values belong to: Open-Meteo's current.time (start of the hour), else
    // the hour of OpenWeather's timestamp.
    const t = Number.isFinite(aq?.current?.time) ? aq.current.time
      : Number.isFinite(owNow?.dt) ? Math.floor(owNow.dt / 3600) * 3600 : null;
    return {
      recorded_at: new Date().toISOString(),
      source_time: t == null ? null : new Date(t * 1000).toISOString(),
      ...air,
      temperature: round(wx?.current?.temperature_2m),
      humidity: round(wx?.current?.relative_humidity_2m, 0),
    };
  }

  async function tick() {
    try {
      const station = await ensureStation();
      if (!station) return;
      const { device, created } = station;
      if (created) {
        const past = await history().catch((err) => {
          console.error('Reference history failed:', err.message);
          return [];
        });
        if (past.length) await ingestReadings(device, past, realtime);
      }
      await ingestReadings(device, [await current()], realtime);
    } catch (err) {
      console.error('Reference update failed:', err.message);
    }
  }

  let timer = null;
  return {
    tick,
    start() {
      console.log(`Reference station: ${openWeatherKey ? 'Open-Meteo + OpenWeather' : 'Open-Meteo'} data for ${latitude}, ${longitude}`);
      timer = setTimeout(async function run() {
        await tick();
        if (timer) timer = setTimeout(run, intervalMs);
      }, 3000);
    },
    stop() {
      clearTimeout(timer);
      timer = null;
    },
  };
}
