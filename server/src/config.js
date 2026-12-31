const env = process.env;

const DEV_SECRET = 'dev-only-insecure-secret-change-me';

// How often a sensor station uploads (REPORT_INTERVAL_MS in the firmware): one complete reading
// every 5 minutes. The app shows a station as "Delayed" once an upload is missed.
const sensorIntervalSeconds = Number(env.SENSOR_INTERVAL_SECONDS ?? 300);

export const config = {
  env: env.NODE_ENV ?? 'development',
  port: Number(env.PORT ?? 4000),
  databaseUrl: env.DATABASE_URL ?? 'postgres://ginhawa:ginhawa@localhost:5432/ginhawa',
  jwtSecret: env.JWT_SECRET ?? DEV_SECRET,
  // Team sign-ins end after 12 hours (and when the passcode changes, or with "sign out everywhere").
  jwtExpiresIn: env.JWT_EXPIRES_IN ?? '12h',
  // Other web origins allowed to call the API from a browser. The website and the Android app (which
  // opens the website) use the server's own address; the list covers an older APK that carries its
  // own screens (https://localhost or capacitor://localhost). "*" allows any origin.
  corsOrigin: env.CORS_ORIGIN ?? 'https://localhost,capacitor://localhost,http://localhost',
  // Optional: serve HTTPS directly from Node (when not running behind the Caddy proxy).
  tlsKeyFile: env.TLS_KEY_FILE,
  tlsCertFile: env.TLS_CERT_FILE,
  // A station that has not reported for this long is shown as offline: three missed uploads
  // (15 minutes at the 5-minute interval), at least 5 minutes.
  offlineAfterSeconds: Number(env.OFFLINE_AFTER_SECONDS ?? Math.max(300, sensorIntervalSeconds * 3)),
  sensorIntervalSeconds,
  // Used for "hour of day" foot-traffic profiles.
  timezone: env.TZ_NAME ?? 'Asia/Manila',
  // Team passcode for managing stations in the app (rename, thresholds, remove). No user accounts.
  adminPasscode: env.ADMIN_PASSCODE ?? '',
  // Shared secret built into the team's firmware: a device that knows it can add itself as a station.
  enrollSecret: env.ENROLL_SECRET ?? '',
  // Reverse geocoding (OpenStreetMap Nominatim) names new stations after their barangay.
  // Set GEOCODE_URL to an empty string to turn it off.
  geocodeUrl: env.GEOCODE_URL ?? 'https://nominatim.openstreetmap.org',
  // Optional reference station fed from the Open-Meteo forecast model (free, no key) for the given
  // position, e.g. before the first sensor is installed. Off unless both coordinates are set.
  reference: {
    latitude: env.REFERENCE_LATITUDE ? Number(env.REFERENCE_LATITUDE) : null,
    longitude: env.REFERENCE_LONGITUDE ? Number(env.REFERENCE_LONGITUDE) : null,
    name: env.REFERENCE_NAME || null,
    airQualityUrl: env.OPEN_METEO_AIR_QUALITY_URL ?? 'https://air-quality-api.open-meteo.com/v1/air-quality',
    weatherUrl: env.OPEN_METEO_WEATHER_URL ?? 'https://api.open-meteo.com/v1/forecast',
    intervalMs: Number(env.REFERENCE_INTERVAL_SECONDS ?? 240) * 1000,
    // Optional second forecast: OpenWeather's Air Pollution API (free key). With a key, the station's
    // air-quality values are the average of both forecasts; if one source fails, the other is used alone.
    openWeatherKey: env.OPENWEATHER_API_KEY || '',
    openWeatherUrl: env.OPENWEATHER_AIR_URL ?? 'https://api.openweathermap.org/data/2.5/air_pollution',
  },
};

if (config.env === 'production' && config.jwtSecret === DEV_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}
if (config.env === 'production' && (!config.adminPasscode || !config.enrollSecret)) {
  throw new Error('ADMIN_PASSCODE and ENROLL_SECRET must be set in production (see .env.example)');
}
