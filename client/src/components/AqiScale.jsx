import { AQI_BANDS, aqiLevel, levelInfo } from '../format.js';

const EDGES = [0, 50, 100, 150, 200, 300, 500];

/**
 * The six AQI bands as one bar, with a marker where the current value sits.
 * `highlight`: dims the other bands so the current category stands out.
 * `even`: equal-width bands (easier to read on a phone than the true 0–500 proportions).
 */
export default function AqiScale({ aqi, highlight = false, even = false }) {
  const level = aqiLevel(aqi);
  let pos = null;
  if (aqi != null) {
    const v = Math.min(aqi, 500);
    if (even) {
      const band = AQI_BANDS[level];
      pos = ((level + (v - band.from) / (band.to - band.from + 1)) / AQI_BANDS.length) * 100;
    } else {
      pos = (v / 500) * 100;
    }
    pos = Math.min(100, Math.max(0, pos));
  }
  const label = aqi == null ? 'AQI scale, no reading' : `AQI ${aqi} on the scale: ${levelInfo(level).label}`;
  return (
    <div className={`aqi-scale ${highlight && aqi != null ? 'aqi-scale-hl' : ''}`} role="img" aria-label={label}>
      <div className="aqi-scale-bar">
        {AQI_BANDS.map((b) => (
          <span
            key={b.level}
            className={`lvl-${b.level} ${b.level === level ? 'active' : ''}`}
            style={{ flexGrow: even ? 1 : b.to - b.from + 1 }}
            title={`${b.from}–${b.to} ${levelInfo(b.level).label}`}
          />
        ))}
        {/* always rendered (hidden without data) so the bar's last segment keeps its rounded end */}
        <span className="aqi-scale-marker" style={{ left: `${pos ?? 0}%`, visibility: pos == null ? 'hidden' : 'visible' }} aria-hidden="true" />
      </div>
      <div className="aqi-scale-labels muted" aria-hidden="true">
        {EDGES.map((v, i) => (
          <span key={v} style={{ left: `${even ? (i / AQI_BANDS.length) * 100 : (v / 500) * 100}%` }}>{v}</span>
        ))}
      </div>
    </div>
  );
}
