# Ginhawa

Air-quality monitoring app: sensor stations send readings to a Node.js API with PostgreSQL, and a
React web app shows them live.

| Path | What it is |
|---|---|
| `server/` | Node.js API (Express, WebSocket, PostgreSQL), migrations, tests, simulator |
| `client/` | React app, served by Caddy (HTTPS) |
| `firmware/ginhawa_node/` | Station firmware (ESP32) |
| `docker-compose.yml` | Database, API and web app |
| `scripts/` | Database backup and restore test (PowerShell) |

## Run it

Requires [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
cp .env.example .env          # set JWT_SECRET, ADMIN_PASSCODE and ENROLL_SECRET
docker compose up -d --build
```

Open **https://localhost** and accept the certificate warning. Add `--profile simulator` to the
command to load sample data.

**Admin:** Settings → Admin login, with `ADMIN_PASSCODE` from `.env`.

**Air quality before a sensor is installed:** set `REFERENCE_LATITUDE` and `REFERENCE_LONGITUDE` in
`.env` (optionally `REFERENCE_NAME`). The app then shows a station with PM2.5, PM10, NO₂, CO, O₃,
temperature and humidity for that position from the [Open-Meteo](https://open-meteo.com) forecast model (CC BY 4.0),
updated every few minutes. Remove the two values to turn it off.

**Phone on the same Wi-Fi:** put the computer's IP address in `.env`
(`SITE_ADDRESS=localhost, <IP>` and `DEFAULT_SNI=<IP>`), run `docker compose up -d --build`, then open
`https://<IP>` on the phone.

**A new station:** flash the firmware with the same `ENROLL_SECRET`; on Wi-Fi it adds itself to the app
as "New station (XXXX)", and the team names it and sets its location in station settings. No manual
adding. To demonstrate this without a second ESP32, run `docker compose run --rm new-station`: a
simulated station without a sensor joins the same way, through `https://ginhawa.site` (or `DEMO_API_URL`
in `.env`), and waits for its first reading (its chip ID starts with `SIM`). The Wi-Fi setup hotspot can
be shown on a real station: hold its BOOT button for 3 seconds. Afterwards remove the simulated station
in the app (station settings → Remove station).

## Security

- **Stations:** each one gets its own random key when it joins (the server keeps only a SHA-256 hash);
  joining needs the team's `ENROLL_SECRET`; a removed station can be blocked from joining again.
  The firmware only uploads to a server whose HTTPS certificate comes from the public authorities
  Cloudflare uses (`server_roots.h`; set `VERIFY_SERVER_CERT 0` in `config.h` only for a LAN demo).
- **Team:** station changes need the admin passcode (checked on the server, 20 attempts per 15 minutes);
  viewing is public and read-only.
- **Input:** every request is validated (ranges, formats) and database queries are parameterized.
- **Secrets:** `.env` and `config.h` stay out of git.
- **Security log:** sign-ins, rejected passcodes, secrets and device keys, and every change by the team
  are logged as `SECURITY …` lines, without any secret: `docker compose logs server | findstr SECURITY`
  (PowerShell) or `| grep SECURITY`.

## Backups

From the project folder, while the app runs (Windows PowerShell):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup.ps1        # -> backups\ginhawa-YYYYMMDD-HHMM.dump
powershell -ExecutionPolicy Bypass -File scripts\restore-test.ps1  # restores the newest backup into a test database and compares
```

Restoring a backup over the live data (only after losing it):

```powershell
docker compose stop server
docker compose cp backups/ginhawa-YYYYMMDD-HHMM.dump db:/tmp/restore.dump
docker compose exec -T db dropdb -U ginhawa ginhawa
docker compose exec -T db createdb -U ginhawa ginhawa
docker compose exec -T db pg_restore -U ginhawa -d ginhawa --no-owner /tmp/restore.dump
docker compose start server
```

## Station firmware

Copy `firmware/ginhawa_node/config.example.h` to `config.h`, fill in the Wi-Fi details, server
address and `ENROLL_SECRET` (same value as in `.env`), and upload with the Arduino IDE (board:
*ESP32 Dev Module*). Libraries: *Sensirion I2C SEN5X*, *Adafruit INA219*, *ArduinoJson*.

## Development

```bash
cd server && npm install && npm run dev     # needs DATABASE_URL, ADMIN_PASSCODE, ENROLL_SECRET
cd client && npm install && npm run dev
```

Tests: `cd server && TEST_DATABASE_URL=postgres://… npm test` (uses a separate, throwaway database).
