import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireDevice } from '../auth.js';
import { config } from '../config.js';
import { ingestReadings } from '../readings.js';
import { limiter, securityEvent } from '../security.js';

const MAX_FUTURE_MS = 5 * 60 * 1000;
// A station keeps at most 20 hours of readings while offline (MAX_BUFFER in the firmware); anything older
// than 48 hours is refused, so a stolen station key cannot write a made-up history.
const MAX_AGE_MS = 48 * 3600 * 1000;

// Refused uploads (wrong key, broken data): 20 per 15 minutes from one network.
const refused = limiter({
  event: 'ingest_locked',
  message: 'Too many refused uploads. Try again in {minutes}.',
  windowMs: 15 * 60 * 1000,
  limit: 20,
  failuresOnly: true,
});
// Uploads per station key: a station sends one every 5 minutes (3 per 15 minutes, a few more on retries).
const perStation = limiter({
  event: 'ingest_rate_limited',
  message: 'Too many uploads from this station. Try again in {minutes}.',
  windowMs: 15 * 60 * 1000,
  limit: 60,
  key: (req) => `station:${crypto.createHash('sha256').update(req.get('x-device-key') ?? '').digest('hex')}`,
});

// Allowed range of each value. A value outside its range (for example a sensor's "not available"
// code) is dropped and logged, and the rest of the reading is kept; one bad value must not cost the
// station its whole reading. A reading with no measurement left is skipped.
const RANGES = {
  pm1: [0, 1000],
  pm25: [0, 1000],
  pm4: [0, 1000],
  pm10: [0, 1000],
  voc_index: [0, 500],
  nox_index: [0, 500],
  temperature: [-40, 85],
  humidity: [0, 100],
  // Power monitor (INA219): pack voltage and current (+ charging / − discharging).
  battery_voltage: [0, 30],
  battery_current: [-20, 20],
  // GPS fix from the station's modem, when available.
  latitude: [-90, 90],
  longitude: [-180, 180],
};
const MEASUREMENTS = Object.keys(RANGES).filter((k) => k !== 'latitude' && k !== 'longitude');
const inRange = (key, v) => v == null || (v >= RANGES[key][0] && v <= RANGES[key][1]);

const num = z.number().finite().nullish();
const readingSchema = z
  .object({
    // Optional: devices without a real-time clock can omit it and the server time is used.
    recorded_at: z.iso.datetime({ offset: true }).optional(),
    ...Object.fromEntries(Object.keys(RANGES).map((k) => [k, num])),
    network: z.enum(['wifi', 'lte']).nullish(),
  })
  .refine((r) => (r.latitude == null) === (r.longitude == null), { message: 'latitude and longitude must be sent together' })
  .transform((r) => {
    const dropped = Object.keys(RANGES).filter((k) => !inRange(k, r[k])).map((k) => `${k}=${r[k]}`);
    const out = { ...r };
    for (const k of Object.keys(RANGES)) if (!inRange(k, r[k])) out[k] = null;
    if (out.latitude == null || out.longitude == null) out.latitude = out.longitude = null;
    const now = Date.now();
    let ts = r.recorded_at ? Date.parse(r.recorded_at) : now;
    const untimed = !r.recorded_at || ts > now + MAX_FUTURE_MS; // no clock yet, or a wrong one: use server time
    if (untimed) ts = now;
    const tooOld = ts < now - MAX_AGE_MS;
    return { reading: { ...out, recorded_at: new Date(ts).toISOString() }, dropped, untimed, tooOld };
  });

// Accepts { readings: [...] } (devices that buffer while offline) or a single reading. A body with
// "readings" is always checked as a batch, never read as an empty single reading.
const payloadSchema = z.preprocess(
  (body) => (body && typeof body === 'object' && !Array.isArray(body) && 'readings' in body ? body : { readings: [body] }),
  z.object({ readings: z.array(readingSchema).min(1).max(500) }),
);

export default function ingestRouter(realtime) {
  const router = Router();

  /**
   * POST /api/v1/ingest
   * Header: X-Device-Key: gnh_...
   */
  router.post('/', refused, perStation, requireDevice, async (req, res) => {
    const result = payloadSchema.safeParse(req.body);
    if (!result.success) {
      // Logged so the reason can be seen without the station's Serial Monitor (docker compose logs server).
      const issues = result.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
      console.warn(
        `Ingest from "${req.device.name}" rejected: ${issues.join('; ')} | sent ${JSON.stringify(req.body ?? null).slice(0, 400)}`,
      );
      throw result.error; // answered with 400 and the same reasons
    }
    const parsed = result.data.readings;
    // Readings without a time of their own were buffered one cycle apart, oldest first, until this upload:
    // the newest gets the arrival time and each earlier one a cycle before, instead of all the same time.
    const untimed = parsed.filter((p) => p.untimed);
    const arrival = Date.now();
    untimed.forEach((p, i) => {
      const back = (untimed.length - 1 - i) * config.sensorIntervalSeconds * 1000;
      p.reading.recorded_at = new Date(arrival - back).toISOString();
    });
    const old = parsed.filter((p) => p.tooOld);
    if (old.length) {
      console.warn(`Ingest from "${req.device.name}": refused ${old.length} reading(s) older than 48 hours`);
      securityEvent(req, 'readings_too_old', { station: req.device.name, count: old.length });
    }
    const dropped = parsed.flatMap((p) => p.dropped);
    if (dropped.length) {
      console.warn(`Ingest from "${req.device.name}": dropped out-of-range value(s) ${[...new Set(dropped)].join(', ')}`);
    }
    const readings = parsed
      .filter((p) => !p.tooOld)
      .map((p) => p.reading)
      .filter((r) => MEASUREMENTS.some((k) => r[k] != null));
    if (!readings.length) {
      console.warn(
        `Ingest from "${req.device.name}" rejected: no valid values | sent ${JSON.stringify(req.body ?? null).slice(0, 400)}`,
      );
      return res.status(400).json({ error: 'No valid values in the reading', dropped: [...new Set(dropped)] });
    }
    const { count, latest } = await ingestReadings(req.device, readings, realtime);
    // The compact status lets the device drive a local LED / buzzer.
    res.status(201).json({ accepted: count, status: { aqi: latest.aqi, level: latest.level, category: latest.category } });
  });

  /**
   * GET /api/v1/ingest/ping
   * Checks a device key and the connection without storing anything (used by the app's
   * "Test connection" button and handy when setting up a new sensor).
   */
  router.get('/ping', requireDevice, (req, res) => {
    res.json({ ok: true, device: { id: req.device.id, name: req.device.name, landmark: req.device.landmark } });
  });

  return router;
}
