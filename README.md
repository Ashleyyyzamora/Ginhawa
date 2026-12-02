# Ginhawa

Air-quality monitoring app: sensor stations send readings to a Node.js API with PostgreSQL, and a
React web app shows them live.

| Path | What it is |
|---|---|
| `server/` | Node.js API (Express, WebSocket, PostgreSQL), migrations, tests, simulator |
| `client/` | React app, served by Caddy (HTTPS) |
| `firmware/ginhawa_node/` | Station firmware (ESP32) |
| `docker-compose.yml` | Database, API and web app |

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
