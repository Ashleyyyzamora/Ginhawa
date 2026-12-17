-- The AQI follows the Philippine DENR scale: PM2.5 above 35.0 µg/m³ is no longer "Fair" (DAO 2020-14).
-- New stations alert above 35.0; stations still on the old default (35.4, the US EPA value) move with it.
ALTER TABLE devices ALTER COLUMN pm25_threshold SET DEFAULT 35.0;
UPDATE devices SET pm25_threshold = 35.0 WHERE pm25_threshold = 35.4;
