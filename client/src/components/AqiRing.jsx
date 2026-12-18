import { AQI_BANDS, aqiLevel, levelInfo } from '../format.js';

// Ring gauge for the AQI: a 270° track in the six category colours, the reading's arc in its
// own colour and the number in the middle. Each category gets an equal share of the ring (like the
// "even" AQI bar), so Good and Fair are not squeezed into a sliver of the 0-500 range.
const SWEEP = 270;
const GAP = 1.6; // degrees between category segments

function position(aqi) {
  if (aqi == null) return 0;
  const v = Math.min(aqi, 500);
  const level = aqiLevel(v);
  const band = AQI_BANDS[level];
  return Math.min(1, (level + (v - band.from) / (band.to - band.from + 1)) / AQI_BANDS.length);
}

// SVG arc from angle a to b (degrees, 0 = up, clockwise) on a circle of radius r around (c, c).
function arc(c, r, a, b) {
  const p = (deg) => {
    const t = ((deg - 90) * Math.PI) / 180;
    return `${(c + r * Math.cos(t)).toFixed(2)} ${(c + r * Math.sin(t)).toFixed(2)}`;
  };
  return `M ${p(a)} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${p(b)}`;
}

export default function AqiRing({ aqi, size = 168, label = 'AQI', small = false }) {
  const level = aqiLevel(aqi);
  const c = 50;
  const r = 42;
  const start = -SWEEP / 2;
  const seg = SWEEP / AQI_BANDS.length;
  const pos = position(aqi);
  const end = start + Math.max(pos * SWEEP, aqi == null ? 0 : 3);
  return (
    <div
      className={`aqi-ring ${small ? 'aqi-ring-sm' : ''} lvl-${level ?? 'none'}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={aqi == null ? 'No AQI reading' : `AQI ${aqi}, ${levelInfo(level).label}`}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {AQI_BANDS.map((b, i) => (
          <path key={b.level} className={`aqi-ring-band lvl-${b.level}`} d={arc(c, r, start + i * seg + GAP / 2, start + (i + 1) * seg - GAP / 2)} />
        ))}
        {aqi != null && <path className="aqi-ring-value" pathLength="1" d={arc(c, r, start, end)} />}
        {aqi != null && (
          <circle className="aqi-ring-knob" cx={c + r * Math.cos(((end - 90) * Math.PI) / 180)} cy={c + r * Math.sin(((end - 90) * Math.PI) / 180)} r="4.2" />
        )}
      </svg>
      <div className="aqi-ring-center" aria-hidden="true">
        <span className="aqi-ring-num">{aqi ?? '—'}</span>
        <span className="aqi-ring-unit">{label}</span>
      </div>
    </div>
  );
}
