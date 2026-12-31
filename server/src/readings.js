import { withTransaction } from './db.js';
import { config } from './config.js';
import { LEVELS, aqiLevel, overallAqi, summarize } from './aqi.js';
import { nameFromGps } from './geocode.js';

// Numeric columns of a reading (averaged in history queries, exported to CSV).
export const METRICS = [
  'pm1', 'pm25', 'pm4', 'pm10', 'voc_index', 'nox_index', 'temperature', 'humidity',
  'battery_voltage', 'battery_current', 'no2', 'co', 'o3',
];
export const PM_FIELDS = ['pm1', 'pm25', 'pm4', 'pm10'];

// Stations measure particles for 1 minute in every 5 to save power, so most uploads carry
// no PM values. The latest particle reading stays valid for this long (two PM cycles).
export const PM_CARRY_MS = 10 * 60 * 1000;
const ALERT_METRICS = [
  ['pm25', 'pm25_threshold'],
  ['voc_index', 'voc_threshold'],
  ['nox_index', 'nox_threshold'],
];

// The SEN55 gas indices need a few minutes to settle after the station starts: the first five-minute
// average after a start reads near 0 (VOC) and 0 (NOx), which is not clean air. A reading that follows
// a gap of more than 1.5 intervals (or a station's first reading) is the first after a start, so its
// VOC and NOx are not stored. Particles, temperature and humidity are kept.
export const WARMUP_GAP_MS = config.sensorIntervalSeconds * 1500;

/**
 * SQL for the 24-hour particle averages of a station (as in the city's daily AQI bulletin): the mean
 * PM2.5 and PM10 of the last 24 hours, with the number of records and of clock hours they cover.
 */
export const dayPmSql = (deviceId) => `SELECT avg(pm25)::real AS pm25, avg(pm10)::real AS pm10,
    count(*)::int AS records, count(DISTINCT date_trunc('hour', recorded_at))::int AS hours
  FROM readings WHERE device_id = ${deviceId} AND pm25 IS NOT NULL AND recorded_at > now() - interval '24 hours'`;

/** The 24-hour AQI from dayPmSql's row: { aqi, level, category, hours, records }, or null without data. */
export function dayAqi(row) {
  if (!row?.records) return null;
  const aqi = overallAqi(row);
  const level = aqiLevel(aqi);
  return { aqi, level, category: LEVELS[level].category, hours: Math.min(row.hours, 24), records: row.records };
}

/** Adds the computed AQI / level / category to a reading row. */
export const withSummary = (r) => (r ? { ...r, ...summarize(r) } : null);

/**
 * Fills a reading's missing PM values from the station's last particle measurement, if that
 * measurement is recent enough, and records when the PM values were measured (pm_recorded_at).
 */
export function withCarriedPm(latest, lastPm) {
  if (!latest) return null;
  if (latest.pm25 != null) return { ...latest, pm_recorded_at: latest.recorded_at };
  if (!lastPm || new Date(latest.recorded_at) - new Date(lastPm.recorded_at) > PM_CARRY_MS) {
    return { ...latest, pm_recorded_at: lastPm?.recorded_at ?? null };
  }
  const pm = Object.fromEntries(PM_FIELDS.map((f) => [f, latest[f] ?? lastPm[f]]));
  return { ...latest, ...pm, pm_recorded_at: lastPm.recorded_at };
}

export const LAST_PM_SQL = `SELECT pm1, pm25, pm4, pm10, recorded_at FROM readings
  WHERE device_id = $1 AND pm25 IS NOT NULL ORDER BY recorded_at DESC LIMIT 1`;

/**
 * SQL for the particle reading about an hour before the station's latest one, for the AQI trend.
 * Readings are compared by the time their data is for: the hour, for hourly sources (source_time),
 * else when they were measured. Takes the newest one 55 min to 3 h before the latest; none if the
 * station has a gap there. `deviceId` is an SQL expression ('$1' or 'd.id').
 */
export const prevPmSql = (deviceId) => `SELECT r.pm25, r.pm10, coalesce(r.source_time, r.recorded_at) AS data_time
  FROM readings r, (SELECT recorded_at, coalesce(source_time, recorded_at) AS data_time FROM readings
    WHERE device_id = ${deviceId} AND pm25 IS NOT NULL ORDER BY recorded_at DESC LIMIT 1) l
  WHERE r.device_id = ${deviceId} AND r.pm25 IS NOT NULL
    AND r.recorded_at BETWEEN l.recorded_at - interval '4 hours' AND l.recorded_at
    AND coalesce(r.source_time, r.recorded_at)
      BETWEEN l.data_time - interval '3 hours' AND l.data_time - interval '55 minutes'
  ORDER BY coalesce(r.source_time, r.recorded_at) DESC, r.recorded_at DESC LIMIT 1`;

/**
 * Adds the AQI trend to a summarized reading: how much the AQI changed since the earlier
 * reading `prev` ({ pm25, pm10, data_time } from prevPmSql), or null when there is nothing to compare.
 */
export function withTrend(latest, prev) {
  if (!latest) return null;
  if (latest.aqi == null || prev?.pm25 == null) return { ...latest, trend: null };
  const before = overallAqi(prev);
  return {
    ...latest,
    trend: { change: latest.aqi - before, previous_aqi: before, since: new Date(prev.data_time).toISOString() },
  };
}

/**
 * Walks the batch in time order and opens / updates / resolves alerts, so readings a
 * device buffered while offline still produce correct alert start and end times.
 * Only state changes hit the database.
 */
async function evaluateAlerts(db, device, readings) {
  const { rows: openRows } = await db.query(
    'SELECT * FROM alerts WHERE device_id = $1 AND resolved_at IS NULL',
    [device.id],
  );
  const open = new Map(openRows.map((a) => [a.metric, { alert: a, peak: a.peak_value }]));
  const events = [];
  const withName = (alert) => ({ ...alert, device_name: device.name });
  const sorted = [...readings].sort((a, b) => a.recorded_at - b.recorded_at);

  for (const reading of sorted) {
    for (const [metric, thresholdCol] of ALERT_METRICS) {
      const value = reading[metric];
      if (value == null) continue;
      const threshold = device[thresholdCol];
      const current = open.get(metric);
      if (value > threshold) {
        if (current) {
          current.peak = Math.max(current.peak, value);
          continue;
        }
        const { rows } = await db.query(
          `INSERT INTO alerts (device_id, metric, threshold, peak_value, started_at)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [device.id, metric, threshold, value, reading.recorded_at],
        );
        open.set(metric, { alert: rows[0], peak: value });
        events.push({ type: 'alert', alert: withName(rows[0]) });
      } else if (current) {
        const { rows } = await db.query(
          `UPDATE alerts SET resolved_at = GREATEST($2::timestamptz, started_at), peak_value = $3
           WHERE id = $1 RETURNING *`,
          [current.alert.id, reading.recorded_at, current.peak],
        );
        open.delete(metric);
        events.push({ type: 'alert_resolved', alert: withName(rows[0]) });
      }
    }
  }
  for (const { alert, peak } of open.values()) {
    if (peak > alert.peak_value) await db.query('UPDATE alerts SET peak_value = $2 WHERE id = $1', [alert.id, peak]);
  }
  return events;
}

/**
 * Stores a batch of readings for a device, updates its alerts and pushes live
 * events to everyone watching. Returns the newest stored reading.
 */
export async function ingestReadings(device, readings, realtime) {
  const result = await withTransaction(async (db) => {
    // First reading after a start (see WARMUP_GAP_MS): leave out its unsettled VOC and NOx.
    const inOrder = [...readings].sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at));
    const { rows: before } = await db.query(
      'SELECT max(recorded_at) AS t FROM readings WHERE device_id = $1 AND recorded_at < $2',
      [device.id, inOrder[0].recorded_at],
    );
    let previous = before[0].t ? new Date(before[0].t).getTime() : null;
    for (const r of inOrder) {
      const t = Date.parse(r.recorded_at);
      if ((previous == null || t - previous > WARMUP_GAP_MS) && (r.voc_index != null || r.nox_index != null)) {
        r.voc_index = null;
        r.nox_index = null;
      }
      previous = t;
    }

    const { rows: stored } = await db.query(
      `INSERT INTO readings (device_id, recorded_at, source_time, network, ${METRICS.join(', ')})
       SELECT $1, r.recorded_at, r.source_time, r.network, ${METRICS.map((m) => `r.${m}`).join(', ')}
       FROM jsonb_to_recordset($2::jsonb) AS r(
         recorded_at timestamptz, source_time timestamptz, network text, ${METRICS.map((m) => `${m} real`).join(', ')})
       RETURNING *`,
      [device.id, JSON.stringify(readings)],
    );
    await db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [device.id]);

    // The station reports its own GPS position; keep the newest fix from this batch.
    const fix = readings
      .filter((r) => r.latitude != null && r.longitude != null)
      .sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at))[0];
    if (fix) {
      await db.query(
        `UPDATE devices SET latitude = $2, longitude = $3, location_updated_at = $4
         WHERE id = $1 AND (location_updated_at IS NULL OR location_updated_at <= $4)`,
        [device.id, fix.latitude, fix.longitude, fix.recorded_at],
      );
    }

    const alertEvents = await evaluateAlerts(db, device, stored);
    const newest = stored.reduce((a, b) => (b.recorded_at > a.recorded_at ? b : a));
    const { rows: lastPm } = newest.pm25 == null ? await db.query(LAST_PM_SQL, [device.id]) : { rows: [] };
    const { rows: prev } = await db.query(prevPmSql('$1'), [device.id]);
    const { rows: day } = await db.query(dayPmSql('$1'), [device.id]);
    return { stored, alertEvents, latest: withCarriedPm(newest, lastPm[0]), prev: prev[0], location: fix, day: day[0] };
  });

  const latest = withTrend(withSummary(result.latest), result.prev);
  const { stored, alertEvents, location } = result;
  realtime.broadcast({
    type: 'reading',
    deviceId: device.id,
    reading: latest,
    aqi_24h: dayAqi(result.day),
    ...(location && { location: { latitude: location.latitude, longitude: location.longitude, updated_at: location.recorded_at } }),
  });
  for (const event of alertEvents) realtime.broadcast(event);
  if (location) nameFromGps(device, location, realtime);
  return { count: stored.length, latest };
}
