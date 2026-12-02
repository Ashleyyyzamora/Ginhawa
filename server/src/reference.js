import { query } from './db.js';
import { generateDeviceKey, hashDeviceKey } from './auth.js';
import { placeName } from './geocode.js';
import { ingestReadings } from './readings.js';
import { REFERENCE_CHIP, uniqueName } from './stations.js';

// Air quality from the Open-Meteo forecast model (CC BY 4.0, open-meteo.com), shown as a station
// so the app has real local data before the first sensor is installed. It reports PM2.5, PM10,
// NO₂, CO, O₃, temperature and humidity; the SEN55-only values (PM1, PM4, VOC and NOx index) stay empty.
const LANDMARK = 'Open-Meteo forecast data';
const BACKFILL_HOURS = 48;
const AIR = 'pm2_5,pm10,nitrogen_dioxide,carbon_monoxide,ozone';

const round = (v, digits = 1) => (v == null ? null : Number(v.toFixed(digits)));

// Open-Meteo values (µg/m³) -> reading columns.
const gases = (src, i) => {
  const at = (k) => (i == null ? src[k] : src[k]?.[i]);
  return { no2: round(at('nitrogen_dioxide')), co: round(at('carbon_monoxide'), 0), o3: round(at('ozone')) };
};

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/**
 * Feeds one station from Open-Meteo: the last 48 hours when it is new, then the current values
 * every `intervalMs` (shorter than the server's offline timeout, so the station shows as online).
 */
export function createReferenceFeed({ realtime, latitude, longitude, name, airQualityUrl, weatherUrl, intervalMs }) {
  const where = `latitude=${latitude}&longitude=${longitude}`;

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
    const past = `${where}&past_days=2&forecast_days=1&timeformat=unixtime`;
    const [aq, wx] = await Promise.all([
      getJson(`${airQualityUrl}?${past}&hourly=${AIR}`),
      getJson(`${weatherUrl}?${past}&hourly=temperature_2m,relative_humidity_2m`),
    ]);
    const weather = new Map(wx.hourly.time.map((t, i) => [t, i]));
    const now = Date.now() / 1000;
    const readings = [];
    aq.hourly.time.forEach((t, i) => {
      if (t > now || t < now - BACKFILL_HOURS * 3600 || aq.hourly.pm2_5[i] == null) return;
      const w = weather.get(t);
      readings.push({
        recorded_at: new Date(t * 1000).toISOString(),
        source_time: new Date(t * 1000).toISOString(),
        pm25: round(aq.hourly.pm2_5[i]),
        pm10: round(aq.hourly.pm10[i]),
        ...gases(aq.hourly, i),
        temperature: w == null ? null : round(wx.hourly.temperature_2m[w]),
        humidity: w == null ? null : round(wx.hourly.relative_humidity_2m[w], 0),
      });
    });
    return readings;
  }

  async function current() {
    const [aq, wx] = await Promise.all([
      getJson(`${airQualityUrl}?${where}&current=${AIR}&timeformat=unixtime`),
      getJson(`${weatherUrl}?${where}&current=temperature_2m,relative_humidity_2m`),
    ]);
    if (aq.current?.pm2_5 == null) throw new Error('Open-Meteo returned no PM2.5 value');
    // current.time is the start of the forecast hour these values belong to.
    const hour = Number.isFinite(aq.current.time) ? new Date(aq.current.time * 1000).toISOString() : null;
    return {
      recorded_at: new Date().toISOString(),
      source_time: hour,
      pm25: round(aq.current.pm2_5),
      pm10: round(aq.current.pm10),
      ...gases(aq.current),
      temperature: round(wx.current?.temperature_2m),
      humidity: round(wx.current?.relative_humidity_2m, 0),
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
      console.log(`Reference station: Open-Meteo data for ${latitude}, ${longitude}`);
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
