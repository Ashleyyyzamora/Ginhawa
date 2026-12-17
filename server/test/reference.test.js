// Reference station fed from Open-Meteo (mocked). Run with: TEST_DATABASE_URL=postgres://... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const dbUrl = process.env.TEST_DATABASE_URL;
const opts = { skip: dbUrl ? false : 'set TEST_DATABASE_URL to run API tests' };

let pool, openMeteo, base, events;

before(async () => {
  if (!dbUrl) return;
  const hourNow = Math.floor(Date.now() / 3600e3) * 3600;
  const hours = Array.from({ length: 72 }, (_, i) => hourNow - 47 * 3600 + i * 3600); // 48 past + 24 future
  openMeteo = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname.startsWith('/missing')) {
      res.statusCode = 503;
      return res.end('{}');
    }
    if (url.pathname.startsWith('/data/2.5/air_pollution')) {
      // OpenWeather: only 'test-key' is accepted (like a key that is active).
      if (url.searchParams.get('appid') !== 'test-key') {
        res.statusCode = 401;
        return res.end(JSON.stringify({ cod: 401, message: 'Invalid API key' }));
      }
      if (url.pathname.endsWith('/history')) {
        const [start, end] = ['start', 'end'].map((k) => Number(url.searchParams.get(k)));
        const list = hours.filter((t) => t >= start && t <= end)
          .map((t) => ({ dt: t, main: { aqi: 2 }, components: { pm2_5: 10, pm10: 20, no2: 7, co: 250, o3: 60 } }));
        return res.end(JSON.stringify({ list }));
      }
      const dt = Math.floor(Date.now() / 1000);
      return res.end(JSON.stringify({ list: [{ dt, main: { aqi: 3 }, components: { pm2_5: 30, pm10: 40, no2: 20, co: 300, o3: 50 } }] }));
    }
    const aq = url.pathname.includes('air');
    if (url.searchParams.has('current')) {
      res.end(JSON.stringify({ current: aq ? { time: hourNow, interval: 3600, pm2_5: 41.26, pm10: 50.4, nitrogen_dioxide: 18.44, carbon_monoxide: 231.7, ozone: 52.06 } : { temperature_2m: 29.4, relative_humidity_2m: 74 } }));
    } else {
      res.end(JSON.stringify({
        hourly: aq
          ? { time: hours, pm2_5: hours.map(() => 8), pm10: hours.map(() => 12), nitrogen_dioxide: hours.map(() => 5), carbon_monoxide: hours.map(() => 150), ozone: hours.map(() => 40) }
          : { time: hours, temperature_2m: hours.map(() => 27), relative_humidity_2m: hours.map(() => 80) },
      }));
    }
  });
  await new Promise((r) => openMeteo.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${openMeteo.address().port}`;
  process.env.DATABASE_URL = dbUrl;
  process.env.GEOCODE_URL = '';
  ({ pool } = await import('../src/db.js'));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const { migrate } = await import('../src/migrate.js');
  await migrate();
});

after(async () => {
  if (!dbUrl) return;
  await pool.end();
  openMeteo.close();
});

async function feed(name, extra = {}) {
  const { createReferenceFeed } = await import('../src/reference.js');
  events = [];
  return createReferenceFeed({
    realtime: { broadcast: (e) => events.push(e) },
    latitude: 10, longitude: 120, name,
    airQualityUrl: `${base}/v1/air-quality`, weatherUrl: `${base}/v1/forecast`, intervalMs: 60000,
    openWeatherUrl: `${base}/data/2.5/air_pollution`,
    ...extra,
  });
}

async function referenceReadings() {
  const { rows: [device] } = await pool.query("SELECT * FROM devices WHERE chip_id = 'OPEN-METEO'");
  const { rows } = await pool.query('SELECT * FROM readings WHERE device_id = $1 ORDER BY recorded_at', [device.id]);
  return rows;
}

const air = (r) => [r.pm25, r.pm10, r.no2, r.co, r.o3];

test('reference station is created with 48 h of history, then keeps the current values coming', opts, async () => {
  const f = await feed('Reference Town');
  await f.tick();
  const { rows: devices } = await pool.query("SELECT * FROM devices WHERE chip_id = 'OPEN-METEO'");
  assert.equal(devices.length, 1);
  assert.equal(devices[0].name, 'Reference Town');
  assert.equal(devices[0].landmark, 'Open-Meteo forecast data');
  assert.ok(devices[0].last_seen_at);

  const { rows: readings } = await pool.query('SELECT * FROM readings WHERE device_id = $1 ORDER BY recorded_at', [devices[0].id]);
  assert.equal(readings.length, 49); // 48 hourly + the current one; no future hours
  const latest = readings.at(-1);
  assert.equal(latest.pm25, 41.3);
  assert.equal(latest.humidity, 74);
  assert.equal(latest.voc_index, null);
  assert.deepEqual([latest.no2, latest.co, latest.o3], [18.4, 232, 52.1]);
  assert.deepEqual([readings[0].no2, readings[0].co, readings[0].o3], [5, 150, 40]);
  // Each reading says which forecast hour it belongs to (the current one: the hour now is in).
  const hourNow = Math.floor(Date.now() / 3600e3) * 3600e3;
  assert.equal(latest.source_time.getTime(), hourNow);
  assert.equal(readings[0].source_time.getTime(), readings[0].recorded_at.getTime());
  assert.ok(events.some((e) => e.type === 'device_created'));
  const reading = events.filter((e) => e.type === 'reading').at(-1).reading;
  assert.equal(reading.aqi, 132); // DENR scale: PM2.5 41.3 → 132 (unhealthy for sensitive groups), PM10 50.4 → 46
  // Trend: compared with the previous forecast hour (PM2.5 8, PM10 12 → AQI 16), not with readings from this hour.
  assert.deepEqual(reading.trend, { change: 116, previous_aqi: 16, since: new Date(hourNow - 3600e3).toISOString() });
  // PM2.5 above the station's 35.0 threshold opens an alert, like a real sensor would.
  assert.ok(events.some((e) => e.type === 'alert' && e.alert.metric === 'pm25'));

  // Next update: one more reading, no duplicate station, no second backfill.
  await f.tick();
  const { rows: [{ count }] } = await pool.query('SELECT count(*)::int FROM readings WHERE device_id = $1', [devices[0].id]);
  assert.equal(count, 50);
  const { rows: [{ n }] } = await pool.query("SELECT count(*)::int AS n FROM devices WHERE chip_id = 'OPEN-METEO'");
  assert.equal(n, 1);
});

test('a removed-and-blocked reference station does not come back', opts, async () => {
  await pool.query("DELETE FROM devices WHERE chip_id = 'OPEN-METEO'");
  await pool.query("INSERT INTO blocked_chips (chip_id) VALUES ('OPEN-METEO')");
  await (await feed()).tick();
  const { rows } = await pool.query("SELECT 1 FROM devices WHERE chip_id = 'OPEN-METEO'");
  assert.equal(rows.length, 0);
});

test('with an OpenWeather key, each value is the average of both forecasts', opts, async () => {
  await pool.query("DELETE FROM blocked_chips WHERE chip_id = 'OPEN-METEO'");
  await pool.query("DELETE FROM devices WHERE chip_id = 'OPEN-METEO'");
  await (await feed('Blend Town', { openWeatherKey: 'test-key' })).tick();
  const readings = await referenceReadings();
  assert.equal(readings.length, 49); // the same hours, no duplicates from the second source
  // History: Open-Meteo 8 / 12 / 5 / 150 / 40 and OpenWeather 10 / 20 / 7 / 250 / 60 µg/m³.
  assert.deepEqual(air(readings[0]), [9, 16, 6, 200, 50]);
  // Now: Open-Meteo 41.26 / 50.4 / 18.44 / 231.7 / 52.06 and OpenWeather 30 / 40 / 20 / 300 / 50.
  const latest = readings.at(-1);
  assert.deepEqual(air(latest), [35.6, 45.2, 19.2, 266, 51]);
  assert.equal(latest.humidity, 74); // weather still from Open-Meteo
  assert.equal(latest.source_time.getTime(), Math.floor(Date.now() / 3600e3) * 3600e3);
});

test('if OpenWeather fails (e.g. a key that is not active yet), Open-Meteo is used alone', opts, async () => {
  await pool.query("DELETE FROM devices WHERE chip_id = 'OPEN-METEO'");
  await (await feed('Fallback Town', { openWeatherKey: 'not-active-yet' })).tick();
  const readings = await referenceReadings();
  assert.equal(readings.length, 49);
  assert.deepEqual(air(readings[0]), [8, 12, 5, 150, 40]);
  assert.deepEqual(air(readings.at(-1)), [41.3, 50.4, 18.4, 232, 52.1]);
});

test('if Open-Meteo fails, OpenWeather is used alone', opts, async () => {
  await pool.query("DELETE FROM devices WHERE chip_id = 'OPEN-METEO'");
  const f = await feed('Backup Town', { openWeatherKey: 'test-key', airQualityUrl: `${base}/missing` });
  await f.tick();
  const readings = await referenceReadings();
  assert.equal(readings.length, 49);
  assert.deepEqual(air(readings[0]), [10, 20, 7, 250, 60]);
  assert.deepEqual(air(readings.at(-1)), [30, 40, 20, 300, 50]);
});
