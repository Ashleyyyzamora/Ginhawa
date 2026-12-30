// End-to-end test against a real PostgreSQL database.
// Run with: TEST_DATABASE_URL=postgres://... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';

const dbUrl = process.env.TEST_DATABASE_URL;
// No user accounts: the team manages stations with a passcode; devices enroll with a team secret.
process.env.ADMIN_PASSCODE = 'team-passcode';
process.env.ENROLL_SECRET = 'team-enroll-secret';
process.env.LOGIN_SHARED_DELAY_MS = '0'; // the delay after many wrong passcodes from all networks
const SECRET = process.env.ENROLL_SECRET;
const opts = { skip: dbUrl ? false : 'set TEST_DATABASE_URL to run API tests' };

let base, wsUrl, instance, pool, geocoder;

before(async () => {
  if (!dbUrl) return;
  // Stand-in for OpenStreetMap Nominatim's reverse geocoding.
  geocoder = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ address: { quarter: 'Carmen', road: 'Sample Street', city: 'Sample City' } }));
  });
  await new Promise((r) => geocoder.listen(0, '127.0.0.1', r));
  process.env.GEOCODE_URL = `http://127.0.0.1:${geocoder.address().port}`;
  process.env.DATABASE_URL = dbUrl;
  ({ pool } = await import('../src/db.js'));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const { start } = await import('../src/index.js');
  instance = await start({ port: 0 });
  base = `http://127.0.0.1:${instance.port}/api/v1`;
  wsUrl = `ws://127.0.0.1:${instance.port}/ws`;
});

after(async () => {
  if (!dbUrl) return;
  await instance.stop();
  await pool.end();
  geocoder.close();
});

async function api(path, { token, deviceKey, enrollSecret, ...init } = {}) {
  const res = await fetch(base + path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
      ...(deviceKey && { 'x-device-key': deviceKey }),
      ...(enrollSecret && { 'x-enroll-secret': enrollSecret }),
    },
    body: init.body && JSON.stringify(init.body),
  });
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, body };
}

function nextMessage(ws, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}`)), 3000);
    ws.on('message', function handler(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === type) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(msg);
      }
    });
  });
}


const enroll = (chip_id, extra = {}, secret = SECRET) =>
  api('/enroll', { method: 'POST', enrollSecret: secret, body: { chip_id, ...extra } });

async function adminToken() {
  return (await api('/admin/login', { method: 'POST', body: { passcode: 'team-passcode' } })).body.token;
}

test('stations add themselves; viewing is public; the team manages with a passcode', opts, async () => {
  // Admin passcode
  assert.equal((await api('/admin/login', { method: 'POST', body: { passcode: 'wrong' } })).status, 401);
  const token = await adminToken();
  assert.ok(token);
  assert.equal((await api('/admin/me', { token })).status, 200);
  assert.equal((await api('/admin/me')).status, 401);

  // Enrollment needs the team secret
  assert.equal((await enroll('A1B2C3D4E5F6', {}, 'nope')).status, 401);
  assert.equal((await api('/enroll', { method: 'POST', body: { chip_id: 'A1B2C3D4E5F6' } })).status, 401);
  assert.equal((await enroll('bad id!')).status, 400);

  // Live channel needs no sign-in
  const ws = new WebSocket(wsUrl);
  const ready = nextMessage(ws, 'ready');
  await new Promise((r) => ws.on('open', r));
  await ready;

  const createdMsg = nextMessage(ws, 'device_created');
  const first = await enroll('a1b2c3d4e5f6');
  assert.equal(first.status, 201);
  const { device, apiKey } = first.body;
  assert.match(apiKey, /^gnh_/);
  assert.equal(device.name, 'New station (E5F6)');
  assert.equal(device.name_from_gps, true);
  assert.equal(device.api_key_hash, undefined);
  assert.equal(device.chip_id, undefined, 'chip ID is only shown to the team');
  assert.equal((await createdMsg).deviceId, device.id);

  // Viewers (no token) see stations and data but cannot change them
  const pub = await api('/devices');
  assert.equal(pub.status, 200);
  assert.equal(pub.body.devices.length, 1);
  assert.equal(pub.body.devices[0].can_manage, false);
  // The app needs these to tell "Live" from "Delayed" and "Offline".
  assert.equal(pub.body.devices[0].forecast, false);
  assert.equal(pub.body.devices[0].expected_interval_s, 300);
  assert.equal(pub.body.devices[0].offline_after_s, 900);
  const asAdmin = await api(`/devices/${device.id}`, { token });
  assert.equal(asAdmin.body.device.can_manage, true);
  assert.equal(asAdmin.body.device.chip_id, 'A1B2C3D4E5F6');
  assert.equal((await api(`/devices/${device.id}`, { method: 'PATCH', body: { name: 'x' } })).status, 401);
  assert.equal((await api(`/devices/${device.id}`, { method: 'DELETE' })).status, 401);
  assert.equal((await api('/devices', { method: 'POST', token, body: { name: 'Manual' } })).status, 404);

  // Ingest + key checks
  assert.equal((await api('/ingest', { method: 'POST', body: { pm25: 5 } })).status, 401);
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: apiKey, body: { pm25: -1 } })).status, 400);
  assert.equal((await api('/ingest/ping', { deviceKey: 'gnh_wrong' })).status, 401);
  assert.equal((await api('/ingest/ping', { deviceKey: apiKey })).body.device.id, device.id);

  // First GPS fix names the station after its barangay
  const renamed = nextMessage(ws, 'device_updated');
  const liveReading = nextMessage(ws, 'reading');
  const liveAlert = nextMessage(ws, 'alert');
  const ingest = await api('/ingest', {
    method: 'POST',
    deviceKey: apiKey,
    body: { pm1: 30, pm25: 60, pm10: 80, voc_index: 120, nox_index: 3, latitude: 10.0772, longitude: 120.0459 },
  });
  assert.equal(ingest.status, 201);
  assert.equal(ingest.body.status.aqi, 215); // DENR scale: PM2.5 60 -> 215, PM10 80 -> 63
  assert.equal((await liveReading).reading.pm25, 60);
  assert.equal((await liveAlert).alert.metric, 'pm25');
  const updated = await renamed;
  assert.equal(updated.device.name, 'Barangay Carmen');
  assert.equal(updated.device.landmark, 'Sample Street, Sample City');
  assert.equal(updated.device.chip_id, undefined);

  // Another high reading raises the peak instead of opening a second alert
  await api('/ingest', { method: 'POST', deviceKey: apiKey, body: { pm25: 90 } });
  let alerts = await api('/alerts?status=open');
  assert.equal(alerts.body.alerts.length, 1);
  assert.equal(alerts.body.alerts[0].peak_value, 90);
  // Only the team acknowledges alerts
  assert.equal((await api(`/alerts/${alerts.body.alerts[0].id}/ack`, { method: 'POST' })).status, 401);
  assert.equal((await api(`/alerts/${alerts.body.alerts[0].id}/ack`, { method: 'POST', token })).status, 200);

  const resolved = nextMessage(ws, 'alert_resolved');
  const t0 = Date.now();
  await api('/ingest', {
    method: 'POST',
    deviceKey: apiKey,
    body: { readings: [
      { recorded_at: new Date(t0 + 1000).toISOString(), pm25: 8, voc_index: 100, nox_index: 1 },
      { recorded_at: new Date(t0 + 2000).toISOString(), pm25: 6, voc_index: 100, nox_index: 1 },
    ] },
  });
  await resolved;
  assert.equal((await api('/alerts?status=open')).body.alerts.length, 0);

  // Public history, profile and CSV
  const raw = await api(`/devices/${device.id}/readings?bucket=raw`);
  assert.equal(raw.body.points.length, 4);
  const agg = await api(`/devices/${device.id}/readings?bucket=1h`);
  assert.equal(agg.body.points.reduce((s, p) => s + p.samples, 0), 4);
  assert.equal((await api(`/devices/${device.id}/hourly-profile`)).status, 200);
  const csv = await api(`/devices/${device.id}/export.csv`);
  assert.equal(csv.body.split('\n').length, 5);
  // Local time (Asia/Manila, UTC+8) comes first; the UTC timestamp is the last column.
  const [csvHead, csvRow] = csv.body.split('\n');
  assert.ok(csvHead.startsWith('local_time (Asia/Manila),pm25,pm10,voc (0-10),nox (0-10),'));
  assert.ok(!csvHead.includes('pm1,') && !csvHead.includes('pm4'));
  assert.ok(csvHead.endsWith(',recorded_at_utc'));
  const cells = csvRow.split(',');
  const utc = new Date(cells.at(-1));
  const local = new Date(utc.getTime() + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
  assert.equal(cells[0], local);
  // The station's first reading is the first after a start: its unsettled VOC / NOx are left out.
  assert.deepEqual([cells[3], cells[4]], ['', '']);
  // Later readings: VOC and NOx on the 0-10 scale the app shows (index 100 -> 2, index 1 -> 0.02).
  const later = csv.body.split('\n').slice(2).map((l) => l.split(','));
  assert.ok(later.some((c) => c[3] === '2' && c[4] === '0.02'));

  // A second station in the same place gets a distinct name
  const second = await enroll('0011223344AA');
  const key2 = second.body.apiKey;
  const renamed2 = nextMessage(ws, 'device_updated');
  await api('/ingest', { method: 'POST', deviceKey: key2, body: { pm25: 5, latitude: 10.0773, longitude: 120.046 } });
  assert.equal((await renamed2).device.name, 'Barangay Carmen 2');

  // The team renames a station: the typed name sticks even when GPS reports again
  const patched = await api(`/devices/${device.id}`, { method: 'PATCH', token, body: { name: 'Carmen Market', pm25_threshold: 50 } });
  assert.equal(patched.body.device.name, 'Carmen Market');
  assert.equal(patched.body.device.name_from_gps, false);
  assert.equal(patched.body.device.pm25_threshold, 50);

  // Enrolling again (e.g. after reflashing) needs the team's "Allow to rejoin"; then it keeps the station
  // and issues a new key
  assert.equal((await enroll('A1B2C3D4E5F6')).status, 409);
  assert.equal((await api(`/devices/${device.id}/allow-rejoin`, { method: 'POST', token })).status, 200);
  const again = await enroll('A1B2C3D4E5F6');
  assert.equal(again.status, 200);
  assert.equal(again.body.device.id, device.id);
  assert.equal(again.body.device.name, 'Carmen Market');
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: apiKey, body: { pm25: 1 } })).status, 401);
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: again.body.apiKey, body: { pm25: 1 } })).status, 201);

  // Remove: the device may join again. Remove and block: it may not.
  const second2 = second.body.device.id;
  assert.equal((await api(`/devices/${second2}`, { method: 'DELETE', token })).status, 204);
  assert.equal((await enroll('0011223344AA')).status, 201);
  const rejoined = (await api('/devices')).body.devices.find((d) => d.name.startsWith('New station'));
  assert.equal((await api(`/devices/${rejoined.id}?block=true`, { method: 'DELETE', token })).status, 204);
  assert.equal((await enroll('0011223344AA')).status, 403);
  ws.close();

  assert.equal((await api(`/devices/${device.id}`, { method: 'DELETE', token })).status, 204);
  assert.equal((await api('/devices')).body.devices.length, 0);
});

test('buffered batch opens and resolves alerts at the readings\' own times', opts, async () => {
  const { body: created } = await enroll('BATCH0001', { name: 'Buffered' });
  // A batch buffered two hours ago (readings older than 48 hours are refused).
  const t0 = Math.floor((Date.now() - 2 * 3600e3) / 60000) * 60000;
  const at = (min, pm25) => ({ recorded_at: new Date(t0 + min * 60000).toISOString(), pm25 });
  // Sent out of order on purpose.
  await api('/ingest', {
    method: 'POST',
    deviceKey: created.apiKey,
    body: { readings: [at(3, 10), at(0, 5), at(1, 50), at(2, 80), at(4, 60)] },
  });
  const { body } = await api(`/alerts?device_id=${created.device.id}`);
  const alerts = body.alerts.sort((a, b) => a.id - b.id);
  assert.equal(alerts.length, 2);
  assert.equal(new Date(alerts[0].started_at).getTime(), t0 + 60000);
  assert.equal(new Date(alerts[0].resolved_at).getTime(), t0 + 3 * 60000);
  assert.equal(alerts[0].peak_value, 80);
  assert.equal(alerts[1].resolved_at, null);
  assert.equal(alerts[1].peak_value, 60);
});

test('an out-of-range value is dropped and the rest of the reading is kept', opts, async (t) => {
  const token = await adminToken();
  const { body: created } = await enroll('RANGE1', { name: 'Range check' });
  const key = created.apiKey;
  const id = created.device.id;
  const recorded_at = new Date(Date.now() - 60e3).toISOString();
  // A sensor's "not available" code (NOx 3276.7) must not cost the station its PM, temperature and humidity.
  const res = await api('/ingest', {
    method: 'POST',
    deviceKey: key,
    body: { readings: [{ recorded_at, pm25: 12, temperature: 30.1, humidity: 71, voc_index: 100, nox_index: 3276.7, network: 'wifi' }] },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.accepted, 1);
  const { body } = await api(`/devices/${id}`, { token });
  const latest = body.device.latest;
  assert.equal(latest.pm25, 12);
  assert.equal(latest.temperature, 30.1);
  assert.equal(latest.humidity, 71);
  assert.equal(latest.nox_index, null);
  assert.equal(latest.network, 'wifi');
  assert.equal(new Date(latest.recorded_at).getTime(), new Date(recorded_at).getTime());
  assert.ok(latest.aqi > 0);

  // Nothing valid left: rejected, and no empty reading is stored.
  const bad = await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [{ pm25: 6553.5, network: 'wifi' }] } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.dropped, ['pm25=6553.5']);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM readings WHERE device_id = $1', [id]);
  assert.equal(rows[0].n, 1);

  // A malformed batch is rejected as a batch, never stored as an empty single reading, and the
  // reason is logged with the station's name.
  const warned = [];
  t.mock.method(console, 'warn', (...args) => warned.push(args.join(' ')));
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [{ pm25: 'high' }] } })).status, 400);
  assert.ok(warned.some((l) => l.includes('"Range check" rejected') && l.includes('readings.0.pm25') && l.includes('"high"')));
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [] } })).status, 400);
  // An empty reading and broken JSON are rejected and logged too.
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [{}] } })).status, 400);
  assert.ok(warned.some((l) => l.includes('"Range check" rejected: no valid values') && l.includes('{"readings":[{}]}')));
  const broken = await fetch(base + '/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-key': key },
    body: '{"readings":[{"pm25":ovf}]}',
  });
  assert.equal(broken.status, 400);
  assert.ok(warned.some((l) => l.includes('Malformed JSON body on POST /api/v1/ingest') && l.includes('ovf')));
  const after = await pool.query('SELECT count(*)::int AS n FROM readings WHERE device_id = $1', [id]);
  assert.equal(after.rows[0].n, 1);
});

test('gas warm-up, readings without a time, 24-hour AQI and hourly averages', opts, async () => {
  const token = await adminToken();
  const { body: created } = await enroll('WARMUP1', { name: 'Warm-up check' });
  const key = created.apiKey;
  const id = created.device.id;
  const at = (minAgo) => new Date(Date.now() - minAgo * 60e3).toISOString();
  const send = (readings) => api('/ingest', { method: 'POST', deviceKey: key, body: { readings } });

  // The first reading after a start keeps its particles but not its unsettled VOC / NOx; the next
  // one (5 minutes later) keeps them; after a 25-minute gap (station off) they are left out again.
  await send([{ recorded_at: at(60), pm25: 10, pm10: 12, voc_index: 3, nox_index: 1, temperature: 30 }]);
  await send([{ recorded_at: at(55), pm25: 20, pm10: 22, voc_index: 105, nox_index: 1, temperature: 30 }]);
  await send([{ recorded_at: at(30), pm25: 30, pm10: 32, voc_index: 4, nox_index: 1, temperature: 31 }]);
  const { rows } = await pool.query(
    'SELECT pm25, voc_index, nox_index FROM readings WHERE device_id = $1 ORDER BY recorded_at', [id]);
  assert.deepEqual(rows.map((r) => [r.pm25, r.voc_index, r.nox_index]), [[10, null, null], [20, 105, 1], [30, null, null]]);

  // A station without a clock buffers readings one cycle apart and sends them without a time: they are
  // spaced back from the arrival time by one cycle (5 minutes) each, oldest first, not stacked together.
  const res = await send([{ pm25: 8, pm10: 9, temperature: 30 }, { pm25: 9, pm10: 10, temperature: 30 }]);
  assert.equal(res.status, 201);
  const { rows: untimed } = await pool.query(
    'SELECT pm25, recorded_at FROM readings WHERE device_id = $1 ORDER BY recorded_at DESC LIMIT 2', [id]);
  assert.deepEqual(untimed.map((r) => r.pm25), [9, 8]);
  assert.equal(untimed[0].recorded_at - untimed[1].recorded_at, 300e3);
  assert.ok(Math.abs(Date.now() - untimed[0].recorded_at.getTime()) < 10e3);

  // 24-hour AQI: the mean PM2.5 (15.4) and PM10 (17) of the last 24 hours -> 31 (Good), from 2 clock hours or less.
  const { body } = await api(`/devices/${id}`, { token });
  assert.equal(body.device.aqi_24h.records, 5);
  assert.equal(body.device.aqi_24h.aqi, 31);
  assert.equal(body.device.aqi_24h.category, 'Good');
  assert.ok(body.device.aqi_24h.hours >= 1 && body.device.aqi_24h.hours <= 2);
  // ... and it comes with each live reading.
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.on('open', r));
  const live = nextMessage(ws, 'reading');
  await send([{ recorded_at: new Date().toISOString(), pm25: 15.4, pm10: 17, temperature: 30 }]);
  assert.equal((await live).aqi_24h.records, 6);
  ws.close();

  // Hourly averages: one row per clock hour with its number of records; VOC / NOx on the 0-10 scale.
  const hourly = await api(`/devices/${id}/export.csv?bucket=1h&from=${encodeURIComponent(at(120))}`);
  const [head, ...lines] = hourly.body.split('\n');
  assert.ok(head.startsWith('hour_start (Asia/Manila),records,pm25,pm10,voc (0-10),nox (0-10),temperature'));
  assert.equal(lines.reduce((n, l) => n + Number(l.split(',')[1]), 0), 6);
  assert.ok(lines.every((l) => /^\d{4}-\d{2}-\d{2} \d{2}:00,/.test(l)));
  const voc = lines.map((l) => l.split(',')[4]).filter(Boolean);
  assert.deepEqual(voc, ['2.1']); // the one settled VOC reading: index 105 / 50
});

test('security limits: sign-in lockout per network, sign out everywhere, old readings, live connections', opts, async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const login = (passcode, ip) =>
    fetch(base + '/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ passcode }),
    });

  // Five wrong passcodes from one network lock it for 15 minutes: each answer says how many tries are left,
  // the last one how long login is paused ...
  for (let i = 0; i < 5; i++) {
    const wrong = await login('wrong', '198.51.100.7');
    assert.equal(wrong.status, 401);
    const body = await wrong.json();
    assert.equal(body.tries_left, 4 - i);
    if (i === 4) assert.ok(body.retry_after_s > 800 && body.retry_after_s <= 900);
    else assert.equal(body.retry_after_s, undefined);
  }
  const locked = await login('team-passcode', '198.51.100.7');
  assert.equal(locked.status, 429);
  const lockedBody = await locked.json();
  assert.match(lockedBody.error, /Too many wrong passcodes\. Try again in 1[45] minutes\./);
  assert.ok(lockedBody.retry_after_s > 800 && lockedBody.retry_after_s <= 900);
  assert.ok(Number(locked.headers.get('retry-after')) > 800);
  // ... while another network can still sign in, and correct sign-ins are never counted.
  for (let i = 0; i < 6; i++) assert.equal((await login('team-passcode', '198.51.100.8')).status, 200);

  // Sign out everywhere: older sign-ins stop working, the device that asked gets a new one.
  const first = (await (await login('team-passcode', '198.51.100.9')).json()).token;
  await new Promise((r) => setTimeout(r, 1100)); // tokens count whole seconds
  const second = (await (await login('team-passcode', '198.51.100.9')).json()).token;
  await new Promise((r) => setTimeout(r, 1100));
  const revoked = await api('/admin/logout-all', { method: 'POST', token: second });
  assert.equal(revoked.status, 200);
  assert.equal((await api('/admin/me', { token: first })).status, 401);
  assert.equal((await api('/admin/me', { token: second })).status, 401);
  assert.equal((await api('/admin/me', { token: revoked.body.token })).status, 200);

  // Stay logged in: 12 more hours, up to 7 days after the passcode was typed.
  const me = await api('/admin/me', { token: revoked.body.token });
  assert.ok(me.body.session.can_extend);
  assert.ok(new Date(me.body.session.expires_at) - Date.now() > 11.9 * 3600e3);
  await new Promise((r) => setTimeout(r, 1100));
  const renewed = await api('/admin/refresh', { method: 'POST', token: revoked.body.token });
  assert.equal(renewed.status, 200);
  const renewedMe = await api('/admin/me', { token: renewed.body.token });
  assert.equal(renewedMe.body.session.signed_in_at, me.body.session.signed_in_at);
  assert.ok(renewedMe.body.session.issued_at > me.body.session.issued_at);
  const { signAdminToken } = await import('../src/auth.js');
  const weekOld = signAdminToken(Math.floor(Date.now() / 1000) - 8 * 86400);
  assert.equal((await api('/admin/refresh', { method: 'POST', token: weekOld })).status, 403);

  // Readings older than 48 hours are refused (a stolen key cannot write a made-up history).
  const { body: created } = await enroll('LIMITS1', { name: 'Limits check' });
  const old = new Date(Date.now() - 3 * 86400e3).toISOString();
  const res = await api('/ingest', { method: 'POST', deviceKey: created.apiKey, body: { readings: [{ recorded_at: old, pm25: 5 }] } });
  assert.equal(res.status, 400);
  const mixed = await api('/ingest', {
    method: 'POST',
    deviceKey: created.apiKey,
    body: { readings: [{ recorded_at: old, pm25: 5 }, { recorded_at: new Date().toISOString(), pm25: 6 }] },
  });
  assert.equal(mixed.body.accepted, 1);

  // The Security page: events with shortened addresses, and the network whose login is paused.
  await new Promise((r) => setTimeout(r, 200));
  const sec = await api('/admin/security', { token: renewed.body.token });
  assert.equal(sec.status, 200);
  const kinds = sec.body.events.map((e) => e.event);
  for (const e of ['admin_login_failed', 'admin_login_paused', 'admin_login_locked', 'admin_login', 'admin_sessions_revoked', 'admin_session_extended', 'readings_too_old']) {
    assert.ok(kinds.includes(e), `${e} is on the Security page`);
  }
  assert.equal(kinds.filter((e) => e === 'readings_too_old').length, 1, 'repeated refusals are kept once per window');
  assert.ok(sec.body.events.every((e) => !/\.\d+$/.test(e.ip ?? '')), 'no full address is stored');
  assert.ok(sec.body.events.some((e) => e.ip === '198.51.100.x' && e.event === 'admin_login_paused' && e.detail.count === 5));
  assert.ok(sec.body.events.some((e) => e.event === 'readings_too_old' && e.detail.station === 'Limits check' && e.kind === 'station'));
  assert.deepEqual(sec.body.paused.map((p) => p.ip), ['198.51.100.x']);
  assert.ok(sec.body.session.can_extend);
  assert.equal((await api('/admin/security')).status, 401);

  // Live updates: messages over 1 kB close the connection.
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.on('open', r));
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  ws.send('x'.repeat(2048));
  assert.equal(await closed, 1009);
});

test('duty-cycled PM is carried forward; battery, network and GPS are stored', opts, async () => {
  const token = await adminToken();
  // A fixed name, so the GPS fix below does not rename it.
  const { body: created } = await enroll('TELEMETRY1', { name: 'Telemetry' });
  const key = created.apiKey;
  const id = created.device.id;
  const t0 = Date.now() - 20 * 60e3;
  const at = (min, extra) => ({ recorded_at: new Date(t0 + min * 60e3).toISOString(), voc_index: 100, nox_index: 1, ...extra });

  // PM measured at minute 0, then gas-only readings (no PM) for the next minutes.
  await api('/ingest', {
    method: 'POST',
    deviceKey: key,
    body: {
      readings: [
        at(0, { pm1: 20, pm25: 40, pm4: 44, pm10: 50, battery_voltage: 3.31, battery_current: -0.12, network: 'wifi' }),
        at(1, { battery_voltage: 3.3, battery_current: 0.8, network: 'lte', latitude: 10.0822, longitude: 120.0472 }),
      ],
    },
  });
  let { body } = await api(`/devices/${id}`, { token });
  let latest = body.device.latest;
  assert.equal(latest.pm25, 40, 'PM carried forward from minute 0');
  assert.equal(latest.aqi, 125); // PM2.5 40 -> 125, PM10 50 -> 46
  assert.equal(new Date(latest.pm_recorded_at).getTime(), t0);
  assert.equal(latest.battery_voltage, 3.3);
  assert.equal(latest.network, 'lte');
  assert.equal(body.device.latitude, 10.0822);
  assert.equal(body.device.name, 'Telemetry');
  assert.ok(body.device.location_updated_at);
  assert.equal(body.device.online, true);

  // Gas-only readings every 5-6 minutes; at minute 12 the PM of minute 0 is too old to carry, so AQI is unknown.
  await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [at(6, {}), at(12, {})] } });
  ({ body } = await api(`/devices/${id}`, { token }));
  latest = body.device.latest;
  assert.equal(latest.pm25, null);
  assert.equal(latest.aqi, null);
  assert.equal(latest.level, 0, 'level still reported from VOC/NOx');

  // History keeps PM gaps as gaps (averages ignore missing values).
  const raw = await api(`/devices/${id}/readings?bucket=raw&from=${new Date(t0 - 1000).toISOString()}`, { token });
  assert.deepEqual(raw.body.points.map((p) => p.pm25), [40, null, null, null]);
  const agg = await api(`/devices/${id}/readings?bucket=1h&from=${new Date(t0 - 3600e3).toISOString()}`, { token });
  assert.equal(agg.body.points.find((p) => p.pm25 != null).pm25, 40);

  // Manual location override by the team.
  const patched = await api(`/devices/${id}`, { method: 'PATCH', token, body: { latitude: 10.08, longitude: 120.05 } });
  assert.equal(patched.body.device.longitude, 120.05);
  assert.equal((await api(`/devices/${id}`, { method: 'PATCH', token, body: { latitude: 10.08 } })).status, 400);
});

test('AQI trend: change since the reading about an hour before, also sent live', opts, async () => {
  const token = await adminToken();
  const { body: created } = await enroll('TREND1', { name: 'Trend' });
  const key = created.apiKey;
  const id = created.device.id;
  const now = Date.now();
  const at = (min, pm25) => ({ recorded_at: new Date(now + min * 60e3).toISOString(), pm25 });
  const trendOf = async () => (await api(`/devices/${id}`, { token })).body.device.latest.trend;

  // Only a reading from 30 minutes ago: nothing an hour older to compare with.
  await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [at(-30, 8)] } });
  assert.equal(await trendOf(), null);

  // 70 min ago 5 µg/m³ (AQI 10), now 12 µg/m³ (AQI 24). The 30-minute-old reading is too recent to count.
  const ws = new WebSocket(wsUrl);
  await nextMessage(ws, 'ready');
  const live = nextMessage(ws, 'reading');
  await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [at(-70, 5), at(0, 12)] } });
  const expected = { change: 14, previous_aqi: 10, since: at(-70).recorded_at };
  assert.deepEqual((await live).reading.trend, expected);
  assert.deepEqual(await trendOf(), expected);
  const { body: list } = await api('/devices');
  assert.deepEqual(list.devices.find((d) => d.id === id).latest.trend, expected);
  ws.close();

  // Same AQI as an hour before: change 0 (shown as "no change").
  await api('/ingest', { method: 'POST', deviceKey: key, body: { readings: [at(1, 5)] } });
  assert.equal((await trendOf()).change, 0);
});

test('a station without GPS is named after the place where the team sets its location', opts, async () => {
  const token = await adminToken();
  const { body: created } = await enroll('NOGPS1');
  const id = created.device.id;
  assert.match(created.device.name, /^New station \(/);
  const ws = new WebSocket(wsUrl);
  await nextMessage(ws, 'ready');
  const renamed = nextMessage(ws, 'device_updated');
  const patched = await api(`/devices/${id}`, { method: 'PATCH', token, body: { latitude: 10.0822, longitude: 120.0472 } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.device.latitude, 10.0822);
  // The location update itself is broadcast first; the place name follows from the lookup.
  let msg = await renamed;
  if (msg.device.name.startsWith('New station')) msg = await nextMessage(ws, 'device_updated');
  assert.match(msg.device.name, /^Barangay Carmen/);
  ws.close();
});

test('"About the readings" text: anyone reads it, only the team edits it', opts, async () => {
  const token = await adminToken();
  assert.deepEqual((await api('/settings/about')).body, { text: null, updated_at: null });
  assert.equal((await api('/settings/about', { method: 'PUT', body: { text: 'Hi' } })).status, 401);
  const saved = await api('/settings/about', { method: 'PUT', token, body: { text: '  **AQI** from PM2.5.\nSecond line  ' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.text, '**AQI** from PM2.5.\nSecond line');
  assert.equal((await api('/settings/about')).body.text, '**AQI** from PM2.5.\nSecond line');
  assert.equal((await api('/settings/about', { method: 'PUT', token, body: { text: 'x'.repeat(2001) } })).status, 400);
  // Empty text goes back to the app's default.
  assert.equal((await api('/settings/about', { method: 'PUT', token, body: { text: '   ' } })).body.text, null);
  assert.equal((await api('/settings/about')).body.text, null);
});

test('security events are logged, without passcodes, secrets or keys', opts, async (t) => {
  const logged = [];
  t.mock.method(console, 'log', (...args) => logged.push(args.join(' ')));
  const token = await adminToken();
  await api('/admin/login', { method: 'POST', body: { passcode: 'wrong-guess-123' } });
  await enroll('LOG0TEST0001', {}, 'not-the-enroll-secret');
  const { body } = await enroll('LOG0TEST0001');
  await api('/ingest', { method: 'POST', deviceKey: 'gnh_fake_device_key_123', body: { pm25: 5 } });
  await api('/settings/about', { method: 'PUT', body: { text: 'x' } });
  await api(`/devices/${body.device.id}`, { method: 'DELETE', token: 'not.a.valid.token' });
  await api(`/devices/${body.device.id}?block=true`, { method: 'DELETE', token });
  await enroll('LOG0TEST0001');

  const lines = logged.filter((l) => l.startsWith('SECURITY '));
  const events = lines.map((l) => l.split(' ')[2]);
  for (const e of [
    'admin_login',
    'admin_login_failed',
    'enroll_rejected',
    'station_enrolled',
    'device_key_rejected',
    'admin_access_denied',
    'station_removed',
    'enroll_blocked',
  ]) {
    assert.ok(events.includes(e), `${e} is logged`);
  }
  assert.ok(lines.some((l) => l.includes('reason=invalid_or_expired_token')));
  assert.ok(lines.some((l) => /station_removed .*chip=LOG0TEST0001 .*blocked=true/.test(l)));
  const all = logged.join('\n');
  for (const secret of ['wrong-guess-123', 'not-the-enroll-secret', 'gnh_fake_device_key_123', 'team-passcode', SECRET, body.apiKey, token]) {
    assert.ok(!all.includes(secret), 'no secret in the log');
  }
});

test('wrong passcodes from many networks never lock the team out; CSV downloads and time ranges are capped', opts, async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const login = (passcode, ip) =>
    fetch(base + '/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ passcode }),
    });
  // Outsiders on seven networks use up their five tries each (35 wrong passcodes, past the shared 30) ...
  for (let n = 0; n < 7; n++) {
    for (let i = 0; i < 5; i++) assert.equal((await login(`guess-${i}`, `203.0.113.${10 + n}`)).status, 401);
  }
  // ... yet the team, on its own network, still signs in, and each outsider network stays paused.
  assert.equal((await login('team-passcode', '203.0.113.99')).status, 200);
  assert.equal((await login('team-passcode', '203.0.113.10')).status, 429);

  // CSV: every record for at most 31 days (the app asks for 30), hourly averages for at most a year;
  // any time range at most 400 days.
  const id = (await api('/devices')).body.devices[0].id;
  const ago = (days) => encodeURIComponent(new Date(Date.now() - days * 86400e3).toISOString());
  assert.equal((await api(`/devices/${id}/export.csv?from=${ago(30)}`)).status, 200);
  const tooLong = await api(`/devices/${id}/export.csv?from=${ago(40)}`);
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.body.error, /at most 31 days/);
  assert.equal((await api(`/devices/${id}/export.csv?bucket=1h&from=${ago(200)}`)).status, 200);
  assert.equal((await api(`/devices/${id}/export.csv?bucket=1h&from=${ago(380)}`)).status, 400);
  assert.equal((await api(`/devices/${id}/readings?from=${ago(500)}`)).status, 400);
});

test('a registered station gets a new key only after the team allows it to rejoin', opts, async (t) => {
  t.mock.method(console, 'log', () => {});
  const token = await adminToken();
  const first = await enroll('REJOIN0001', { name: 'Rejoin check' });
  assert.equal(first.status, 201);
  const id = first.body.device.id;
  // Someone with the enroll secret sends this station's hardware ID: refused, and the real key keeps working.
  for (let i = 0; i < 11; i++) assert.equal((await enroll('REJOIN0001')).status, 409);
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: first.body.apiKey, body: { pm25: 3 } })).status, 201);
  // The team sees the request and only the team can allow it; the public never sees these fields.
  assert.equal((await api(`/devices/${id}/allow-rejoin`, { method: 'POST' })).status, 401);
  assert.ok((await api(`/devices/${id}`, { token })).body.device.rejoin_requested_at);
  const pub = (await api(`/devices/${id}`)).body.device;
  assert.ok(!('rejoin_until' in pub) && !('rejoin_requested_at' in pub) && !('chip_id' in pub));
  const allowed = await api(`/devices/${id}/allow-rejoin`, { method: 'POST', token });
  assert.equal(allowed.status, 200);
  const minutes = (new Date(allowed.body.device.rejoin_until) - Date.now()) / 60000;
  assert.ok(minutes > 29 && minutes <= 30);
  // Within the 30 minutes it joins again, not locked out by its earlier asks, and keeps the station; once only.
  const again = await enroll('REJOIN0001');
  assert.equal(again.status, 200);
  assert.equal(again.body.device.id, id);
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: first.body.apiKey, body: { pm25: 3 } })).status, 401);
  assert.equal((await api('/ingest', { method: 'POST', deviceKey: again.body.apiKey, body: { pm25: 3 } })).status, 201);
  assert.equal((await enroll('REJOIN0001')).status, 409);
  assert.equal((await api(`/devices/${id}`, { method: 'DELETE', token })).status, 204);
});
