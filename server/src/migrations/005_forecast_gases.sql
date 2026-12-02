-- Gases from the Open-Meteo forecast station (µg/m³). The SEN55 does not measure these;
-- it reports VOC and NOx as an index instead.
ALTER TABLE readings
  ADD COLUMN no2 real,  -- nitrogen dioxide
  ADD COLUMN co  real,  -- carbon monoxide
  ADD COLUMN o3  real;  -- ozone
