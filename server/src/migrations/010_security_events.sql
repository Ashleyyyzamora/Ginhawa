-- Security events kept for the app's Security page (sign-ins, refused passcodes and stations, blocks).
-- Addresses are stored shortened (203.0.113.x); rows older than 30 days are deleted by the server.
CREATE TABLE security_events (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  event   text NOT NULL,
  kind    text NOT NULL,          -- signin | blocked | station
  ip      text,
  device  text,
  detail  jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX security_events_at ON security_events (at DESC);
