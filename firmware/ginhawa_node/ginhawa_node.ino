/*
 * Ginhawa monitoring station: ESP32 DevKit V1 (ESP32-WROOM-32) + Sensirion SEN55 + INA219,
 *   on 3 x 18650 Li-ion cells (1S3P). Wi-Fi only; an A7670SA 4G modem is optional (LTE_ENABLED).
 *
 * Power-saving schedule:
 *   - VOC index, NOx index, temperature and humidity: sampled every second
 *   - particles (PM1.0/2.5/4.0/10): the SEN55 fan and laser run 1 minute in every 5;
 *     the first 30 s after start-up are discarded, the rest are averaged
 *   - every 5 minutes (REPORT_INTERVAL_MS), right after the particle window: average the samples
 *     (particles from that window, the rest over the whole 5 minutes), read the battery, and upload,
 *     so every reading has all values
 *   - LTE (optional, LTE_ENABLED): a modem is used for uploads only when no saved Wi-Fi network is in range;
 *     without it, readings are kept (up to 20 hours) until Wi-Fi is back
 *
 * Wi-Fi is set up from a phone, no reflashing needed (see wifi_setup.h): the station opens the
 * hotspot "Ginhawa-Setup-XXXX" for a few minutes after power-on when no saved network is in range,
 * when the BOOT button is held for 3 seconds, and (Wi-Fi-only stations) after 15 minutes offline.
 * It remembers up to 5 networks.
 * The station's location is set by the team in the app (station settings).
 *
 * Wiring:
 *   SEN55 pin 1 VDD -> 5 V boost, pin 2 GND, pin 3 SDA -> GPIO21, pin 4 SCL -> GPIO22,
 *   pin 5 SEL -> GND (I2C), pin 6 NC; 4.7 kΩ pull-ups from SDA/SCL to 3.3 V.
 *   INA219 on the same I2C bus (0x40), in the battery + line: VIN+ from the fuse (battery side), VIN- to the
 *   station's + wire. It reads + while the battery drains, so the sign is flipped below (app: + = charging).
 *   A7670SA: TXD -> GPIO16, RXD <- GPIO17, PWRKEY <- GPIO4, VBAT from the battery rail,
 *   LTE antenna on MAIN (no GNSS antenna). No status LEDs. BOOT button (GPIO0) opens the Wi-Fi setup.
 *
 * Libraries (Arduino Library Manager):
 *   "Sensirion I2C SEN5X" (+ "Sensirion Core"), "Adafruit INA219", "ArduinoJson" v7
 * Board: "ESP32 Dev Module" (esp32 by Espressif)
 *
 * First power-on: POST {API_BASE_URL}/api/v1/enroll with header X-Enroll-Secret and
 *   {"chip_id": <ESP32 hardware ID>} -> the station is added to the app and receives its own key,
 *   which is kept in flash (Preferences). If the server ever rejects the key, it enrolls again.
 * Upload: POST {API_BASE_URL}/api/v1/ingest with header X-Device-Key, JSON
 *   {"readings":[{recorded_at, pm1..pm10 (only when measured), voc_index, nox_index,
 *                 temperature, humidity, battery_voltage, battery_current, network}]}
 * Readings are buffered while offline and sent as one batch when the connection returns.
 */
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <time.h>
#include <ArduinoJson.h>
#include <SensirionI2CSen5x.h>
#include <Adafruit_INA219.h>
#include <sys/time.h>
#include <Preferences.h>
#include "config.h"
#include "lte.h"
#include "wifi_setup.h"
#include "server_roots.h"

// 1 = upload only to a server whose HTTPS certificate comes from a public authority in server_roots.h
// (Cloudflare tunnel / real domain). 0 = encrypt without checking, for a LAN demo with Caddy's own local
// certificate. A ROOT_CA_PEM set in config.h is used instead of the list.
#ifndef VERIFY_SERVER_CERT
#define VERIFY_SERVER_CERT 1
#endif

static const size_t MAX_BUFFER = 240;  // 20 hours at one reading per 5 minutes

struct Reading {
  time_t ts;  // 0 when the clock wasn't synced yet: the server then uses its own time
  float pm1, pm25, pm4, pm10, voc, nox, temp, rh, battV, battA;
};

SensirionI2CSen5x sen5x;
Adafruit_INA219 ina219(INA219_ADDR);
bool haveIna = false;
Reading buffer[MAX_BUFFER];
size_t buffered = 0;

struct Acc {
  double sum = 0;
  uint16_t n = 0;
  void add(float v) { if (!isnan(v)) { sum += v; n++; } }
  float avg() const { return n ? sum / n : NAN; }
};
Acc aPm1, aPm25, aPm4, aPm10, aVoc, aNox, aTemp, aRh, aV, aA;

unsigned long reportSlot = 0, lastSample = 0, pmStartedAt = 0;
bool pmOn = false;
bool senOk = false;               // the SEN55 accepted the last mode command
uint8_t senReadFails = 0;         // failed readings in a row
unsigned long lastSenRetry = 0, lastSenErrLog = 0;

Preferences prefs;
String deviceKey;  // issued by the server at enrollment, stored in flash

bool onLte = false;               // Wi-Fi was unavailable: uploads go through the LTE modem
unsigned long lastWifiTry = 0;
unsigned long lastWifiOk = 0, lastAutoSetup = 0;
unsigned long lastEnrollTry = 0;
// Wi-Fi-only station that lost its network: open the setup hotspot again after this long offline
// (and at most every SETUP_REOPEN_MS), so the Wi-Fi can be changed without opening the box.
const unsigned long OFFLINE_SETUP_MS = 15UL * 60 * 1000, SETUP_REOPEN_MS = 30UL * 60 * 1000;

// ---------------------------------------------------------------- helpers

bool clockSynced() { return time(nullptr) > 1700000000; }

// Internet time (UTC) whenever the station is on Wi-Fi.
void syncClockOverWifi() { configTime(0, 0, "pool.ntp.org", "time.google.com"); }

// No Wi-Fi: take the time from the mobile network instead (if the carrier sends it).
void syncClockOverLte() {
  time_t t;
  if (clockSynced() || !lte::up() || !lte::networkTime(t)) return;
  struct timeval tv = {t, 0};
  settimeofday(&tv, nullptr);
  Serial.println("Clock set from the mobile network");
}

void addField(JsonObject o, const char *key, float v, int digits) {
  if (!isnan(v)) o[key] = serialized(String(v, digits));
}

// ---------------------------------------------------------------- SEN55

const int I2C_SDA = 21, I2C_SCL = 22;
const uint32_t I2C_HZ = 50000;  // the SEN55 allows up to 100 kHz; slower is kinder to long wires

// Correction ADDED to the SEN55's temperature (°C). The sensor already removes its own heat; set a negative
// value in config.h only if a thermometer next to the station shows it reads warm (e.g. -1.5).
#ifndef TEMP_OFFSET_C
#define TEMP_OFFSET_C 0.0
#endif

// If a chip was left holding SDA low (e.g. the ESP32 reset in the middle of a transfer), clock SCL until
// it lets go, then send a STOP so every chip on the bus starts fresh. Run only while Wire is stopped.
void i2cFreeBus() {
  pinMode(I2C_SDA, INPUT_PULLUP);
  pinMode(I2C_SCL, OUTPUT_OPEN_DRAIN);
  digitalWrite(I2C_SCL, HIGH);
  delayMicroseconds(20);
  for (int i = 0; i < 9 && digitalRead(I2C_SDA) == LOW; i++) {
    digitalWrite(I2C_SCL, LOW);
    delayMicroseconds(20);
    digitalWrite(I2C_SCL, HIGH);
    delayMicroseconds(20);
  }
  pinMode(I2C_SDA, OUTPUT_OPEN_DRAIN);  // STOP: SDA goes low -> high while SCL is high
  digitalWrite(I2C_SCL, LOW);
  delayMicroseconds(20);
  digitalWrite(I2C_SDA, LOW);
  delayMicroseconds(20);
  digitalWrite(I2C_SCL, HIGH);
  delayMicroseconds(20);
  digitalWrite(I2C_SDA, HIGH);
  delayMicroseconds(20);
}

// (Re)start the I2C bus and reset the SEN55. Called at power-on and again whenever the sensor stops answering.
void startSensor(bool restartBus) {
  if (restartBus) Wire.end();
  i2cFreeBus();
  Wire.begin(I2C_SDA, I2C_SCL, I2C_HZ);
  sen5x.begin(Wire);
  delay(60);  // the SEN55 listens 50 ms after power-on
  if (uint16_t err = sen5x.deviceReset()) Serial.printf("SEN55 reset error %u\n", err);
  sen5x.setTemperatureOffsetSimple(TEMP_OFFSET_C);
}

// Particle sensing on/off: full measurement mode vs. the SEN55's gas/RH/T-only mode.
void setPm(bool on) {
  uint16_t err = on ? sen5x.startMeasurement() : sen5x.startMeasurementWithoutPm();
  if (err) Serial.printf("SEN55 mode change error %u (retrying every 15 s)\n", err);
  else if (!senOk) Serial.println("SEN55 measuring");
  senOk = !err;
  senReadFails = 0;
  pmOn = on;
  if (on) pmStartedAt = millis();
}

// ---------------------------------------------------------------- upload

String buildBody(const char *network) {
  JsonDocument doc;
  JsonArray arr = doc["readings"].to<JsonArray>();
  for (size_t i = 0; i < buffered; i++) {
    const Reading &r = buffer[i];
    JsonObject o = arr.add<JsonObject>();
    if (r.ts) {
      char iso[25];
      strftime(iso, sizeof iso, "%Y-%m-%dT%H:%M:%SZ", gmtime(&r.ts));
      o["recorded_at"] = iso;
    }
    addField(o, "pm1", r.pm1, 1);  // omitted (NaN) outside the particle window
    addField(o, "pm25", r.pm25, 1);
    addField(o, "pm4", r.pm4, 1);
    addField(o, "pm10", r.pm10, 1);
    addField(o, "voc_index", r.voc, 0);
    addField(o, "nox_index", r.nox, 0);
    addField(o, "temperature", r.temp, 1);
    addField(o, "humidity", r.rh, 1);
    addField(o, "battery_voltage", r.battV, 3);
    addField(o, "battery_current", r.battA, 3);
    o["network"] = network;
  }
  String body;
  serializeJson(doc, body);
  return body;
}

bool certChecked() { return strlen(ROOT_CA_PEM) > 0 || VERIFY_SERVER_CERT; }

// HTTPS request over Wi-Fi with one extra header: POST when there is a body, else GET.
// Returns the HTTP status (negative on network errors).
int httpsWifi(const char *path, const String &body, const char *header, const String &value, String &resp) {
  WiFiClientSecure client;
  bool verify = certChecked();
  if (strlen(ROOT_CA_PEM) > 0) client.setCACert(ROOT_CA_PEM);
  else if (VERIFY_SERVER_CERT) client.setCACert(SERVER_ROOTS_PEM);
  else client.setInsecure();  // LAN demo only: encrypts but doesn't verify the server
  // Certificates are only valid between two dates: give internet time a moment after joining Wi-Fi.
  for (int i = 0; verify && i < 50 && !clockSynced(); i++) delay(100);

  HTTPClient http;
  http.setTimeout(8000);
  http.begin(client, String(API_BASE_URL) + path);
  http.addHeader("Content-Type", "application/json");
  http.addHeader(header, value);
  int code = body.length() ? http.POST(body) : http.GET();
  if (code < 0) {
    char err[120];
    if (client.lastError(err, sizeof err)) {
      Serial.printf("Secure connection failed: %s\n", err);
      if (verify && strstr(err, "X509")) Serial.println("The server's certificate was not accepted (see VERIFY_SERVER_CERT in config.h).");
    }
  }
  resp = http.getString();
  http.end();
  return code;
}

int post(const char *path, const String &body, const char *header, const String &value, String &resp) {
  if (!onLte) return httpsWifi(path, body, header, value, resp);
  return lte::post(String(API_BASE_URL) + path, body, String(header) + ": " + value, resp);
}

// Start-up check of the way to the server (Wi-Fi, HTTPS certificate, this station's key), so the
// connection can be tested with the ESP32 alone, before any reading exists. Stores nothing.
void serverCheck() {
  if (onLte || !wifisetup::connected() || deviceKey.length() == 0) return;  // not enrolled: enrolling tests it
  String resp;
  int code = httpsWifi("/api/v1/ingest/ping", "", "X-Device-Key", deviceKey, resp);
  if (code == 200) {
    Serial.printf("Server check: OK, secure connection to %s (%s)\n", API_BASE_URL,
                  certChecked() ? "certificate verified" : "certificate NOT checked: VERIFY_SERVER_CERT 0");
  } else if (code == 401) {
    Serial.println("Server check: the server doesn't know this station's key; it joins again with its next reading.");
  } else if (code < 0) {
    Serial.println("Server check: FAILED, no secure connection to the server (reason above).");
  } else {
    Serial.printf("Server check: the server answered HTTP %d\n", code);
  }
}

String chipId() {
  char id[13];
  snprintf(id, sizeof id, "%012llX", (unsigned long long)ESP.getEfuseMac());
  return String(id);
}

// Adds this station to the app (first power-on) or gets a new key (e.g. after the old one was rejected).
bool enroll() {
  JsonDocument doc;
  doc["chip_id"] = chipId();
  if (strlen(STATION_NAME) > 0) doc["name"] = STATION_NAME;
  if (strlen(STATION_LANDMARK) > 0) doc["landmark"] = STATION_LANDMARK;
  String body, resp;
  serializeJson(doc, body);
  int code = post("/api/v1/enroll", body, "X-Enroll-Secret", ENROLL_SECRET, resp);
  JsonDocument res;
  if ((code == 200 || code == 201) && !deserializeJson(res, resp) && res["apiKey"].is<const char *>()) {
    deviceKey = res["apiKey"].as<String>();
    prefs.putString("key", deviceKey);
    Serial.printf("Enrolled as \"%s\" (chip %s)\n", (const char *)(res["device"]["name"] | "?"), chipId().c_str());
    return true;
  }
  Serial.printf("Enrollment failed (HTTP %d): %s\n", code, resp.c_str());
  if (code == 403) Serial.println("This device was blocked by the Ginhawa team.");
  return false;
}

bool upload(float battV) {
  if (buffered == 0) return true;
  unsigned long now = millis();

  // Wi-Fi first. While on LTE, only look for Wi-Fi every WIFI_RETRY_MS (searching costs power), unless a
  // network was just added from the setup page.
  bool wifiNow = wifisetup::connected();
  // While the setup hotspot is open, leave the searching to the setup page (a scan would drop the phone).
  if (!wifiNow && !wifisetup::portalActive() && (!onLte || now - lastWifiTry >= WIFI_RETRY_MS)) {
    lastWifiTry = now;
    wifiNow = wifisetup::connect();
    if (wifiNow) syncClockOverWifi();
  }
  if (wifiNow) {
    lastWifiOk = now;
    if (onLte) { Serial.println("Wi-Fi is back: LTE modem off"); lte::down(); }
    onLte = false;
  } else if (!LTE_ENABLED && now - lastWifiOk >= OFFLINE_SETUP_MS && !wifisetup::portalActive() &&
             (lastAutoSetup == 0 || now - lastAutoSetup >= SETUP_REOPEN_MS)) {
    lastAutoSetup = now;
    Serial.println("No Wi-Fi for a while: opening the setup hotspot");
    wifisetup::openPortal();
  } else if (LTE_ENABLED && !onLte) {
    wifisetup::sleepRadio();  // don't keep the radio searching (stays on while the setup hotspot is open)
    onLte = true;
  }

  if (onLte && !isnan(battV) && battV < LTE_MIN_BATTERY_V) {
    Serial.printf("Battery %.2f V: too low to start the LTE modem, keeping readings\n", battV);
    return false;
  }
  if (onLte) syncClockOverLte();
  if (deviceKey.length() == 0 && !enroll()) return false;  // readings stay buffered

  String resp;
  int code = post("/api/v1/ingest", buildBody(onLte ? "lte" : "wifi"), "X-Device-Key", deviceKey, resp);

  if (code == 201) {
    JsonDocument res;
    if (!deserializeJson(res, resp)) {
      Serial.printf("Uploaded %u reading(s) over %s: %s\n", (unsigned)buffered, onLte ? "LTE" : "Wi-Fi",
                    (const char *)(res["status"]["category"] | "?"));
    }
    buffered = 0;
    return true;
  }
  Serial.printf("Upload failed (HTTP %d): %s\n", code, resp.c_str());
  if (code == 400) buffered = 0;  // payload rejected: don't retry the same bad data forever
  if (code == 401) {               // key no longer valid (e.g. station removed): enroll again next time
    deviceKey = "";
    prefs.remove("key");
  }
  return false;
}

// ---------------------------------------------------------------- setup / loop

void setup() {
  Serial.begin(115200);

  startSensor(false);
  setPm(true);  // start with a particle window

  if (LTE_ENABLED) lte::begin();

  prefs.begin("ginhawa", false);
  deviceKey = prefs.getString("key", "");
  Serial.printf("Chip ID %s, %s\n", chipId().c_str(), deviceKey.length() ? "already enrolled" : "will join the app once on Wi-Fi");

  haveIna = ina219.begin();
  if (!haveIna) Serial.println("INA219 not found: battery data will be omitted");

  wifisetup::begin("Ginhawa-Setup-" + chipId().substring(8));
  if (wifisetup::connect()) {
    syncClockOverWifi();
    serverCheck();
  }
  else wifisetup::openPortal();  // no saved network in range: let someone add one from a phone
  Serial.println("Ginhawa station ready. VOC/NOx need a few minutes to warm up after power-on.");
}

void loop() {
  unsigned long now = millis();

  // Particle window: on for PM_ON_MS at the start of every PM_CYCLE_MS.
  bool wantPm = (now % PM_CYCLE_MS) < PM_ON_MS;
  if (!senOk) {
    if (now - lastSenRetry >= 15000) {  // the sensor didn't answer: restart the bus and try again
      lastSenRetry = now;
      startSensor(true);
      setPm(wantPm);
    }
  } else if (wantPm != pmOn) {
    setPm(wantPm);
  }

  wifisetup::loop();  // setup page and BOOT button

  // Join the app as soon as there is Wi-Fi, before the first reading (e.g. no sensor fitted yet).
  if (deviceKey.length() == 0 && !onLte && wifisetup::connected() &&
      (lastEnrollTry == 0 || now - lastEnrollTry >= 60000)) {
    lastEnrollTry = now;
    enroll();
  }

  if (now - lastSample >= 1000) {
    lastSample = now;
    float pm1, pm25, pm4, pm10, rh, temp, voc, nox;
    uint16_t err = senOk ? sen5x.readMeasuredValues(pm1, pm25, pm4, pm10, rh, temp, voc, nox) : 1;
    if (!err) {
      senReadFails = 0;
      if (pmOn && now - pmStartedAt >= PM_WARMUP_MS) {  // skip fan spin-up
        aPm1.add(pm1); aPm25.add(pm25); aPm4.add(pm4); aPm10.add(pm10);
      }
      aRh.add(rh); aTemp.add(temp); aVoc.add(voc); aNox.add(nox);  // NaN (warming up) is skipped
    } else if (senOk) {
      if (now - lastSenErrLog >= 60000) {
        lastSenErrLog = now;
        Serial.printf("SEN55 read error %u\n", err);
      }
      if (++senReadFails >= 10) senOk = false;  // 10 s without a reading: restart the sensor
    }
    if (haveIna) {
      aV.add(ina219.getBusVoltage_V() + ina219.getShuntVoltage_mV() / 1000.0);
      aA.add(-ina219.getCurrent_mA() / 1000.0);  // + = charging (current into the battery), - = draining
    }
  }

  // Report at the end of each particle window (PM_ON_MS into the cycle) and every REPORT_INTERVAL_MS after,
  // on a fixed schedule: with the 5-minute default every reading has particles and everything else.
  unsigned long slot = now >= PM_ON_MS ? (now - PM_ON_MS) / REPORT_INTERVAL_MS + 1 : 0;
  if (slot != reportSlot) {
    reportSlot = slot;
    if (aTemp.n || aVoc.n || aPm25.n) {
      Serial.printf("Reading: PM2.5 %.1f ug/m3, %.1f C, %.0f%% RH, VOC %.0f, NOx %.0f (nan = not ready yet)\n",
                    aPm25.avg(), aTemp.avg(), aRh.avg(), aVoc.avg(), aNox.avg());
    } else {
      Serial.println("No SEN55 readings since the last report");
    }
    if (aVoc.n > 0 || aPm25.n > 0) {
      if (buffered == MAX_BUFFER) {  // drop the oldest reading
        memmove(buffer, buffer + 1, sizeof(Reading) * (MAX_BUFFER - 1));
        buffered--;
      }
      buffer[buffered++] = {clockSynced() ? time(nullptr) : 0, aPm1.avg(), aPm25.avg(), aPm4.avg(), aPm10.avg(),
                            aVoc.avg(), aNox.avg(), aTemp.avg(), aRh.avg(), aV.avg(), aA.avg()};
    }
    float battV = aV.avg();
    aPm1 = aPm25 = aPm4 = aPm10 = aVoc = aNox = aTemp = aRh = aV = aA = Acc();
    upload(battV);
  }
}
