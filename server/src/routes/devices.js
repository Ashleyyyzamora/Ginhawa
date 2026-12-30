import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { config } from '../config.js';
import { adminDenied, optionalAdmin } from '../auth.js';
import { limiter, securityEvent } from '../security.js';
import { HttpError, isUuid } from '../http.js';
import { METRICS } from '../readings.js';
import { DEVICE_SELECT, serializeDevice } from '../stations.js';
import { nameFromGps } from '../geocode.js';
import { REJOIN_MINUTES } from './enroll.js';

const BUCKETS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '6h': 21600, '1d': 86400 };
const MAX_POINTS = 500;
// Longest time range one request may ask for, so a request cannot make the database scan years of data.
const MAX_SPAN_DAYS = 400;
// CSV downloads (public, like all viewing): every record for at most 31 days (the app asks for 30), hourly
// averages for at most a year, and never more than EXPORT_MAX_ROWS rows.
const EXPORT_RAW_DAYS = 31;
const EXPORT_HOURLY_DAYS = 366;
const EXPORT_MAX_ROWS = 20000;

// Each device is a station: `name` is where it is placed (e.g. "Barangay Carmen"),
// `landmark` is the exact spot (e.g. "near the public market entrance").
const deviceFields = {
  name: z.string().trim().min(1).max(100),
  landmark: z.string().trim().max(200).nullish(),
};
const updateSchema = z
  .object({
    ...deviceFields,
    pm25_threshold: z.number().positive().max(1000),
    voc_threshold: z.number().positive().max(500),
    nox_threshold: z.number().positive().max(500),
    // Location set by the team (stations have no GPS of their own).
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    // true: name the station after the place at its location (it becomes false when renamed by hand).
    name_from_gps: z.boolean(),
  })
  .partial()
  .refine((b) => ('latitude' in b) === ('longitude' in b), { message: 'latitude and longitude must be sent together' });

const rangeSchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  bucket: z.enum(['auto', 'raw', ...Object.keys(BUCKETS)]).default('auto'),
});

async function loadDevice(req) {
  const { id } = req.params;
  if (!isUuid(id)) throw new HttpError(404, 'Station not found');
  const { rows } = await query(`${DEVICE_SELECT} WHERE d.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, 'Station not found');
  return rows[0];
}

async function loadManagedDevice(req) {
  if (!req.admin) {
    adminDenied(req);
    throw new HttpError(401, 'Admin sign-in required');
  }
  return loadDevice(req);
}

// The unique index on (name, landmark) turns duplicate stations into a clear message.
function duplicateStation(err) {
  if (err.code === '23505' && err.constraint === 'devices_station_unique_idx') {
    return new HttpError(409, 'A station with that name and landmark already exists');
  }
  return err;
}

function resolveRange(q) {
  const { from, to, bucket } = rangeSchema.parse(q);
  // Default "to" allows for device clocks running slightly ahead of the server.
  const toDate = to ? new Date(to) : new Date(Date.now() + 5 * 60 * 1000);
  const fromDate = from ? new Date(from) : new Date(Date.now() - 24 * 3600 * 1000);
  if (fromDate >= toDate) throw new HttpError(400, '`from` must be before `to`');
  const spanSeconds = (toDate - fromDate) / 1000;
  if (spanSeconds > MAX_SPAN_DAYS * 86400) throw new HttpError(400, `Choose at most ${MAX_SPAN_DAYS} days`);
  let seconds = null;
  if (bucket === 'auto') {
    seconds = Object.values(BUCKETS).find((s) => spanSeconds / s <= MAX_POINTS) ?? BUCKETS['1d'];
  } else if (bucket !== 'raw') {
    seconds = BUCKETS[bucket];
  }
  return { fromDate, toDate, seconds };
}

export default function devicesRouter(realtime) {
  const router = Router();
  router.use(optionalAdmin); // viewing is public; changes need the admin passcode

  router.get('/', async (req, res) => {
    const { rows } = await query(`${DEVICE_SELECT} ORDER BY lower(d.name), lower(coalesce(d.landmark, ''))`);
    res.json({ devices: rows.map((r) => serializeDevice(r, req.admin)) });
  });

  router.get('/:id', async (req, res) => {
    res.json({ device: serializeDevice(await loadDevice(req), req.admin) });
  });

  router.patch('/:id', async (req, res) => {
    const device = await loadManagedDevice(req);
    const body = updateSchema.parse(req.body);
    if (body.landmark === '') body.landmark = null;
    // A name typed by the team wins over the GPS name.
    if (('name' in body || 'landmark' in body) && !('name_from_gps' in body)) body.name_from_gps = false;
    const keys = Object.keys(body);
    if (keys.length) {
      let sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
      if ('latitude' in body) sets += `, location_updated_at = ${body.latitude == null ? 'NULL' : 'now()'}`;
      await query(`UPDATE devices SET ${sets} WHERE id = $1`, [device.id, ...keys.map((k) => body[k] ?? null)]).catch(
        (err) => {
          throw duplicateStation(err);
        },
      );
    }
    const updated = serializeDevice(await loadDevice(req), req.admin);
    securityEvent(req, 'station_updated', { station: updated.name, fields: keys.join(',') });
    // Named from its location: look up the place when the location is set, or when naming is switched on.
    const turnedOn = body.name_from_gps === true && !device.name_from_gps;
    if (updated.name_from_gps && updated.latitude != null && ('latitude' in body || turnedOn)) {
      const fix = { latitude: updated.latitude, longitude: updated.longitude };
      // Switched on without moving it: forget the old position so the place is looked up anyway.
      nameFromGps({ ...device, name_from_gps: true, ...(turnedOn && { latitude: null, longitude: null }) }, fix, realtime);
    }
    // Admin-only fields stay out of the broadcast, which goes to everyone.
    const { can_manage, chip_id, rejoin_until, rejoin_requested_at, ...shared } = updated;
    realtime.broadcast({ type: 'device_updated', device: shared });
    res.json({ device: updated });
  });

  /**
   * POST /devices/:id/allow-rejoin (team): for the next REJOIN_MINUTES this registered station may join
   * again and get a new key (after its memory was erased or its firmware reinstalled). Used once.
   */
  router.post('/:id/allow-rejoin', async (req, res) => {
    const device = await loadManagedDevice(req);
    await query('UPDATE devices SET rejoin_until = now() + make_interval(mins => $2) WHERE id = $1', [device.id, REJOIN_MINUTES]);
    securityEvent(req, 'station_rejoin_allowed', { station: device.name, minutes: REJOIN_MINUTES });
    res.json({ device: serializeDevice(await loadDevice(req), true) });
  });

  /** DELETE /devices/:id?block=true  — block=true also stops that device from joining again. */
  router.delete('/:id', async (req, res) => {
    const device = await loadManagedDevice(req);
    const block = req.query.block === 'true' || req.query.block === '1';
    if (block && device.chip_id) {
      await query('INSERT INTO blocked_chips (chip_id) VALUES ($1) ON CONFLICT DO NOTHING', [device.chip_id]);
    }
    await query('DELETE FROM devices WHERE id = $1', [device.id]);
    securityEvent(req, 'station_removed', { station: device.name, chip: device.chip_id, blocked: block && !!device.chip_id });
    realtime.broadcast({ type: 'device_deleted', deviceId: device.id });
    res.status(204).end();
  });

  /**
   * GET /devices/:id/readings?from=ISO&to=ISO&bucket=auto|raw|1m|5m|15m|1h|6h|1d
   * Aggregated (average) time series; defaults to the last 24 h.
   */
  router.get('/:id/readings', async (req, res) => {
    const device = await loadDevice(req);
    const { fromDate, toDate, seconds } = resolveRange(req.query);
    let rows;
    if (seconds == null) {
      ({ rows } = await query(
        `SELECT recorded_at AS t, network, ${METRICS.join(', ')} FROM readings
         WHERE device_id = $1 AND recorded_at >= $2 AND recorded_at < $3
         ORDER BY recorded_at LIMIT 5000`,
        [device.id, fromDate, toDate],
      ));
    } else {
      ({ rows } = await query(
        `SELECT date_bin(make_interval(secs => $4), recorded_at, TIMESTAMPTZ '2000-01-01') AS t,
           ${METRICS.map((m) => `avg(${m})::real AS ${m}`).join(', ')},
           max(pm25)::real AS pm25_max, count(*)::int AS samples
         FROM readings
         WHERE device_id = $1 AND recorded_at >= $2 AND recorded_at < $3
         GROUP BY 1 ORDER BY 1`,
        [device.id, fromDate, toDate, seconds],
      ));
    }
    res.json({ from: fromDate, to: toDate, bucket_seconds: seconds, points: rows });
  });

  /**
   * GET /devices/:id/hourly-profile?days=7
   * Average pollution per hour of day — shows how foot traffic affects air quality.
   */
  router.get('/:id/hourly-profile', async (req, res) => {
    const device = await loadDevice(req);
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query);
    const { rows } = await query(
      `SELECT extract(hour FROM recorded_at AT TIME ZONE $3)::int AS hour,
         avg(pm25)::real AS pm25, avg(voc_index)::real AS voc_index, avg(nox_index)::real AS nox_index,
         count(*)::int AS samples
       FROM readings
       WHERE device_id = $1 AND recorded_at >= now() - make_interval(days => $2)
       GROUP BY 1 ORDER BY 1`,
      [device.id, days, config.timezone],
    );
    res.json({ days, timezone: config.timezone, hours: rows });
  });

  // PM1.0 and PM4.0 are still stored but not exported or shown: the AQI and the city's monitoring use PM2.5 and PM10.
  const EXPORT_METRICS = METRICS.filter((m) => m !== 'pm1' && m !== 'pm4');
  // VOC and NOx are exported on the 0–10 scale the app shows (the CLENRO numbering): sensor index ÷ 50.
  const ON_TEN = { voc_index: 'voc (0-10)', nox_index: 'nox (0-10)' };
  const exportColumn = (m) => (ON_TEN[m] ? `round((${m} / 50.0)::numeric, 2)::float8 AS ${m}` : m);

  // Decimals of the hourly averages (VOC / NOx are on the 0–10 scale).
  const HOURLY_DECIMALS = { voc_index: 2, nox_index: 2, battery_voltage: 2, battery_current: 3 };
  const hourlyColumn = (m) => {
    const avg = ON_TEN[m] ? `avg(${m}) / 50.0` : `avg(${m})`;
    return `round((${avg})::numeric, ${HOURLY_DECIMALS[m] ?? 1})::float8 AS ${m}`;
  };

  /**
   * GET /devices/:id/export.csv?from&to[&bucket=1h] — raw readings for analysis in Excel / Python, or with
   * bucket=1h the hourly averages (the mean of the records of each clock hour, with their number), which
   * line up with hourly data such as CLENRO's.
   */
  // CSV files are the heaviest requests: 30 per 10 minutes from one network.
  const downloads = limiter({
    event: 'export_rate_limited',
    message: 'Too many downloads. Try again in {minutes}.',
    windowMs: 10 * 60 * 1000,
    limit: 30,
  });

  router.get('/:id/export.csv', downloads, async (req, res) => {
    const device = await loadDevice(req);
    const { fromDate, toDate } = resolveRange({ ...req.query, bucket: 'raw' });
    const hourly = req.query.bucket === '1h';
    const maxDays = hourly ? EXPORT_HOURLY_DAYS : EXPORT_RAW_DAYS;
    if (toDate - fromDate > maxDays * 86400e3 + 10 * 60e3) {
      throw new HttpError(400, `Choose at most ${maxDays} days ${hourly ? 'of hourly averages' : 'of readings'}`);
    }
    const safeName = device.name.replace(/[^a-z0-9-_]+/gi, '_');
    if (hourly) {
      const { rows } = await query(
        `SELECT to_char(date_trunc('hour', recorded_at AT TIME ZONE $4), 'YYYY-MM-DD HH24:MI') AS hour_local,
                count(*)::int AS records,
                ${EXPORT_METRICS.map(hourlyColumn).join(', ')} FROM readings
         WHERE device_id = $1 AND recorded_at >= $2 AND recorded_at < $3 GROUP BY 1 ORDER BY 1 LIMIT $5`,
        [device.id, fromDate, toDate, config.timezone, EXPORT_MAX_ROWS],
      );
      const header = [`hour_start (${config.timezone})`, 'records', ...EXPORT_METRICS.map((m) => ON_TEN[m] ?? m)].join(',');
      const lines = rows.map((r) =>
        [r.hour_local, r.records, ...EXPORT_METRICS.map((m) => (r[m] == null ? '' : r[m]))].join(','),
      );
      res.type('text/csv').attachment(`${safeName}_hourly_averages.csv`).send([header, ...lines].join('\n'));
      return;
    }
    // Local (station) time first, as "YYYY-MM-DD HH:MM:SS" so Excel reads it as a date and time;
    // the UTC timestamp is kept as the last column.
    const { rows } = await query(
      `SELECT recorded_at, to_char(recorded_at AT TIME ZONE $4, 'YYYY-MM-DD HH24:MI:SS') AS local_time,
              ${EXPORT_METRICS.map(exportColumn).join(', ')} FROM readings
       WHERE device_id = $1 AND recorded_at >= $2 AND recorded_at < $3 ORDER BY recorded_at LIMIT $5`,
      [device.id, fromDate, toDate, config.timezone, EXPORT_MAX_ROWS],
    );
    const header = [`local_time (${config.timezone})`, ...EXPORT_METRICS.map((m) => ON_TEN[m] ?? m), 'recorded_at_utc'].join(',');
    const lines = rows.map((r) =>
      [r.local_time, ...EXPORT_METRICS.map((m) => (r[m] == null ? '' : r[m])), r.recorded_at.toISOString()].join(','),
    );
    const filename = `${safeName}_readings.csv`;
    res.type('text/csv').attachment(filename).send([header, ...lines].join('\n'));
  });

  return router;
}
