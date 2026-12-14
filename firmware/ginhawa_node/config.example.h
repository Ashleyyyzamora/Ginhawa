// Copy this file to config.h and fill in your values. config.h is git-ignored.
#pragma once

// Wi-Fi is set up from a phone, no reflashing needed: when no saved network is in range (or the BOOT
// button is held for 3 s) the station opens the hotspot "Ginhawa-Setup-XXXX" for SETUP_PORTAL_MS.
// Join it, pick a network, type its password, Save. The station remembers up to 5 networks.
// Optional: one network to save right away when flashing (leave "your-wifi" to skip).
#define WIFI_SSID      "your-wifi"
#define WIFI_PASSWORD  "your-wifi-password"

// Password of the setup hotspot (8+ characters), so passers-by can't change the station's Wi-Fi.
// "" makes the hotspot open.
#define SETUP_PASSWORD   "change-this-password"
#define SETUP_PORTAL_MS  300000   // the hotspot closes 5 minutes after it was last used

// Base URL of the Ginhawa server, WITHOUT a trailing slash.
//   Through the Cloudflare tunnel (permanent address):  "https://ginhawa.site"
//   Docker on your laptop, same Wi-Fi only:  "https://192.168.1.20"   (set SITE_ADDRESS/DEFAULT_SNI in .env to that IP)
// The LTE fallback reaches the server over the internet, so it needs a public address (domain or VPS).
#define API_BASE_URL   "https://ginhawa.site"

// Team secret: the same value as ENROLL_SECRET in the server's .env, and the same for every station.
// On first power-on the station uses it to add itself to the app and receives its own key, which it
// keeps in flash memory. No per-station setup in the app is needed.
#define ENROLL_SECRET  "paste-ENROLL_SECRET-from-.env"

// Optional fixed name and landmark. Leave both "" to name the station in the app: set its location in
// the station's settings and it is named after the barangay there (or type a name).
#define STATION_NAME      ""
#define STATION_LANDMARK  ""

// Server certificate check (HTTPS). With VERIFY_SERVER_CERT 1 the station only uploads to a server whose
// certificate comes from one of the public authorities Cloudflare uses (Let's Encrypt, Google Trust
// Services, SSL.com, Sectigo; listed in server_roots.h), so a fake server can't receive the readings or
// the device key. Set 0 only for a LAN demo with Caddy's own local certificate (API_BASE_URL with an IP):
// the connection is then encrypted but the server isn't checked.
#define VERIFY_SERVER_CERT  1
// Optional: one specific root CA PEM to trust instead of that list ("" = use the list).
#define ROOT_CA_PEM    ""

// How often to average and upload a reading (ms). VOC, NOx, temperature and humidity
// are sampled every second; particles are measured PM_ON_MS out of every PM_CYCLE_MS.
// The reading is sent right after each particle window, so with REPORT_INTERVAL_MS equal to
// PM_CYCLE_MS every reading has all values (one complete reading every 5 minutes).
// The server's SENSOR_INTERVAL_SECONDS (.env, default 300) should match.
#define REPORT_INTERVAL_MS 300000
#define PM_CYCLE_MS        300000   // 5 minutes
#define PM_ON_MS            60000   // particle sensor (fan + laser) on for 1 minute
#define PM_WARMUP_MS        30000   // ignore the first 30 s after the fan starts

// Temperature correction (°C) added to the sensor's reading. Leave 0 unless a thermometer next to the
// station disagrees: if the station reads 1.5 °C too warm, set -1.5.
#define TEMP_OFFSET_C  0.0

// INA219 power monitor on the same I2C bus (battery voltage and current).
// If it is not found at start-up, battery data is simply omitted.
#define INA219_ADDR       0x40

// ---- Optional SIMCom A7670SA breakout (4G LTE, 3.3 V logic) on UART2 ----
// 0 = Wi-Fi only (no modem fitted). 1 = a modem is wired as below and takes over when no Wi-Fi is in range.
#define LTE_ENABLED     0
#define LTE_RX_PIN      16   // ESP32 RX2  <- module TXD
#define LTE_TX_PIN      17   // ESP32 TX2  -> module RXD
#define LTE_PWRKEY_PIN   4   // -> module PWRKEY (through the breakout's transistor)
#define LTE_APN         "internet"   // Smart: "internet"; Globe: "internet.globe.com.ph"
#define LTE_MIN_BATTERY_V  3.5       // below this the modem is not started (it needs >= 3.4 V)
#define WIFI_RETRY_MS   600000       // while on LTE, try Wi-Fi again every 10 minutes

// Pins in use: 21, 22 (I2C), 0 (BOOT button, Wi-Fi setup); 4, 16, 17 only with the modem.
