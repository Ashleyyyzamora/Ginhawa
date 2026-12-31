import Icon from './Icon.jsx';
import { trendInfo } from '../format.js';

/** "Up 3 in the last hour": how the AQI moved since about an hour before (up means worse air). */
export default function AqiTrend({ reading }) {
  const t = trendInfo(reading);
  if (!t) return null;
  return (
    <span className={`trend trend-${t.dir}`} title="Change in the air quality number. Higher means worse air.">
      <Icon name={`trend-${t.dir}`} size={15} />
      <span><span className="sr-only">Air quality </span>{t.text}</span>
    </span>
  );
}
