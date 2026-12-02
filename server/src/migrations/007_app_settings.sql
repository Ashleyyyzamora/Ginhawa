-- Small app-wide texts the team can edit in the app (e.g. "About the readings" in Settings).
CREATE TABLE app_settings (
  key         text PRIMARY KEY,
  value       text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
