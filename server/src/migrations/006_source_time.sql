-- When the source says its value applies. Set for the Open-Meteo forecast station (the forecast
-- hour); sensors leave it empty because their recorded_at already is the measurement time.
ALTER TABLE readings ADD COLUMN source_time timestamptz;
