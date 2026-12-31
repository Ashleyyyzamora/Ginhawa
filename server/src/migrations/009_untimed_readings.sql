-- Readings a station sent without a time (its clock was not set yet) used to be stamped on arrival, so a
-- buffered reading and the current one got the same time, a millisecond apart (e.g. 10:27:04.353 and .354).
-- They were taken one cycle (5 minutes) apart, oldest first: move each earlier one back by one cycle.
-- The forecast station is left alone. New uploads are spaced this way by the server (routes/ingest.js).
WITH stacked AS (
  SELECT r.id,
         row_number() OVER (PARTITION BY r.device_id, date_trunc('second', r.recorded_at)
                            ORDER BY r.recorded_at DESC, r.id DESC) - 1 AS k
  FROM readings r JOIN devices d ON d.id = r.device_id
  WHERE d.chip_id IS DISTINCT FROM 'OPEN-METEO'
)
UPDATE readings r SET recorded_at = r.recorded_at - make_interval(secs => 300 * s.k)
FROM stacked s WHERE r.id = s.id AND s.k > 0;

-- The first reading after a station starts holds the unsettled VOC and NOx of the gas sensor's warm-up
-- (near 0); new uploads leave them out (WARMUP_GAP_MS in readings.js). Apply the same rule to the stored
-- readings: a reading more than 1.5 cycles (450 s) after the previous one, or a station's first reading.
WITH g AS (
  SELECT id, recorded_at - lag(recorded_at) OVER (PARTITION BY device_id ORDER BY recorded_at) AS gap
  FROM readings
)
UPDATE readings r SET voc_index = NULL, nox_index = NULL
FROM g
WHERE r.id = g.id AND (g.gap IS NULL OR g.gap > interval '450 seconds')
  AND (r.voc_index IS NOT NULL OR r.nox_index IS NOT NULL);
