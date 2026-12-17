import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overallAqi, pm10ToAqi, pm25ToAqi, summarize } from '../src/aqi.js';

test('PM2.5 -> AQI follows the DENR breakpoints (DAO 2020-14)', () => {
  assert.equal(pm25ToAqi(0), 0);
  assert.equal(pm25ToAqi(25.0), 50);
  assert.equal(pm25ToAqi(25.1), 51);
  assert.equal(pm25ToAqi(35.0), 100);
  assert.equal(pm25ToAqi(35.1), 101);
  assert.equal(pm25ToAqi(45.09), 150); // truncated to 45.0
  assert.equal(pm25ToAqi(55.0), 200);
  assert.equal(pm25ToAqi(55.1), 201);
  assert.equal(pm25ToAqi(90.0), 300);
  assert.equal(pm25ToAqi(90.1), 301);
  assert.equal(pm25ToAqi(900), 500);
  assert.equal(pm25ToAqi(null), null);
});

test('PM10 -> AQI follows the DENR PM10 breakpoints', () => {
  assert.equal(pm10ToAqi(0), 0);
  assert.equal(pm10ToAqi(54.9), 50); // truncated to 54
  assert.equal(pm10ToAqi(55), 51);
  assert.equal(pm10ToAqi(154), 100);
  assert.equal(pm10ToAqi(155), 101);
  assert.equal(pm10ToAqi(254), 150);
  assert.equal(pm10ToAqi(354), 200);
  assert.equal(pm10ToAqi(424), 300);
  assert.equal(pm10ToAqi(425), 301);
  assert.equal(pm10ToAqi(2000), 500);
  assert.equal(pm10ToAqi(undefined), null);
});

test('overall AQI is the higher of PM2.5 and PM10', () => {
  assert.equal(overallAqi({ pm25: 10, pm10: 120 }), 83); // PM2.5 -> 20, PM10 -> 83
  assert.equal(overallAqi({ pm25: 40, pm10: 30 }), 125); // PM2.5 -> 125, PM10 -> 28
  assert.equal(overallAqi({ pm25: 12 }), 24);
  assert.equal(overallAqi({}), null);
});

test('summary takes the worst pollutant', () => {
  assert.deepEqual(summarize({ pm25: 5, voc_index: 100, nox_index: 1 }), { aqi: 10, level: 0, category: 'Good' });
  assert.equal(summarize({ pm25: 30 }).category, 'Fair');
  assert.equal(summarize({ pm25: 5, voc_index: 300, nox_index: 1 }).category, 'Very Unhealthy');
  assert.equal(summarize({ pm25: 40, voc_index: 100 }).level, 2);
  assert.equal(summarize({ pm25: 5, pm10: 160 }).category, 'Unhealthy for Sensitive Groups');
  assert.equal(summarize({}).category, 'Unknown');
});
