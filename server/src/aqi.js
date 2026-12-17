// Air-quality classification helpers.
//
// The AQI follows the Philippine DENR Air Quality Index, the scale CLENRO and the city's continuous
// ambient air quality bulletin use: six categories over 0-500. PM2.5 uses the breakpoints of DENR
// Administrative Order 2020-14; PM10 uses the DENR PM10 breakpoints (0-54 Good, 55-154 Fair, ...).
// The overall AQI is the higher of the two, as in the city's "overall air quality index".
// VOC / NOx use Sensirion's index scale (SGP40/SGP41/SEN5x sensors), where
// 100 (VOC) and 1 (NOx) are the "typical" baseline for the location.

export const LEVELS = [
  { level: 0, category: 'Good' },
  { level: 1, category: 'Fair' },
  { level: 2, category: 'Unhealthy for Sensitive Groups' },
  { level: 3, category: 'Very Unhealthy' },
  { level: 4, category: 'Acutely Unhealthy' },
  { level: 5, category: 'Emergency' },
];

// [concLow, concHigh, aqiLow, aqiHigh]
const PM25_BREAKPOINTS = [   // µg/m³, DAO 2020-14 (truncated to 0.1 µg/m³)
  [0.0, 25.0, 0, 50],
  [25.1, 35.0, 51, 100],
  [35.1, 45.0, 101, 150],
  [45.1, 55.0, 151, 200],
  [55.1, 90.0, 201, 300],
  [90.1, 500.0, 301, 500],   // "above 90": the order sets no upper limit; the index is capped at 500
];
const PM10_BREAKPOINTS = [   // µg/m³ (truncated to whole µg/m³)
  [0, 54, 0, 50],
  [55, 154, 51, 100],
  [155, 254, 101, 150],
  [255, 354, 151, 200],
  [355, 424, 201, 300],
  [425, 604, 301, 500],
];

function toIndex(c, table) {
  const top = table[table.length - 1][1];
  if (c > top) return 500;
  for (const [cLo, cHi, iLo, iHi] of table) {
    // A value in the small gap between two bands (e.g. 25.0..25.1) belongs to the upper band.
    if (c <= cHi) return Math.round(((iHi - iLo) / (cHi - cLo)) * (Math.max(c, cLo) - cLo) + iLo);
  }
  return 500;
}

export function pm25ToAqi(pm25) {
  if (pm25 == null || Number.isNaN(pm25)) return null;
  return toIndex(Math.max(0, Math.floor(pm25 * 10) / 10), PM25_BREAKPOINTS);
}

export function pm10ToAqi(pm10) {
  if (pm10 == null || Number.isNaN(pm10)) return null;
  return toIndex(Math.max(0, Math.floor(pm10)), PM10_BREAKPOINTS);
}

/** Overall AQI of a reading: the higher of the PM2.5 and PM10 indices (null when neither is measured). */
export function overallAqi(reading) {
  const values = [pm25ToAqi(reading?.pm25), pm10ToAqi(reading?.pm10)].filter((v) => v != null);
  return values.length ? Math.max(...values) : null;
}

export function aqiLevel(aqi) {
  if (aqi == null) return null;
  if (aqi <= 50) return 0;
  if (aqi <= 100) return 1;
  if (aqi <= 150) return 2;
  if (aqi <= 200) return 3;
  if (aqi <= 300) return 4;
  return 5;
}

// Sensirion guidance, mapped onto the same 0..5 scale so the app can use one colour key.
export function vocLevel(index) {
  if (index == null) return null;
  if (index <= 150) return 0;
  if (index <= 250) return 1;
  if (index <= 400) return 3;
  return 4;
}

export function noxLevel(index) {
  if (index == null) return null;
  if (index <= 20) return 0;
  if (index <= 150) return 1;
  if (index <= 300) return 3;
  return 4;
}

/** Overall air-quality summary for one reading: the worst of the AQI (PM2.5 / PM10), VOC and NOx. */
export function summarize(reading) {
  const aqi = overallAqi(reading);
  const levels = [aqiLevel(aqi), vocLevel(reading.voc_index), noxLevel(reading.nox_index)].filter(
    (l) => l != null,
  );
  const level = levels.length ? Math.max(...levels) : null;
  return {
    aqi,
    level,
    category: level == null ? 'Unknown' : LEVELS[level].category,
  };
}
