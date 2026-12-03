// 4G LTE fallback through a SIMCom A7670SA module, using the module's built-in HTTP(S) AT commands
// (AT+HTTPINIT / HTTPPARA / HTTPDATA / HTTPACTION / HTTPREAD). It also gives the station the time
// (from the mobile network) when there is no Wi-Fi to get it from the internet.
// Bench-test with the exact breakout you buy: command replies can differ between firmware versions.
#pragma once
#include <Arduino.h>
#include <time.h>
#include "config.h"

namespace lte {

HardwareSerial &at = Serial2;
bool powered = false;

// Send a command and wait for `expect` (or "ERROR"). Returns true when `expect` was seen.
bool cmd(const String &c, const char *expect = "OK", unsigned long timeout = 3000, String *out = nullptr) {
  if (c.length()) {  // an empty command just waits for more output of the previous one
    while (at.available()) at.read();
    at.println(c);
  }
  String buf;
  unsigned long t0 = millis();
  while (millis() - t0 < timeout) {
    while (at.available()) buf += (char)at.read();
    if (buf.indexOf(expect) >= 0) { if (out) *out = buf; return true; }
    if (buf.indexOf("ERROR") >= 0) break;
    delay(10);
  }
  if (out) *out = buf;
  return false;
}

void pulsePwrKey() {
  digitalWrite(LTE_PWRKEY_PIN, HIGH);
  delay(1000);
  digitalWrite(LTE_PWRKEY_PIN, LOW);
}

void begin() {
  pinMode(LTE_PWRKEY_PIN, OUTPUT);
  digitalWrite(LTE_PWRKEY_PIN, LOW);
  at.begin(115200, SERIAL_8N1, LTE_RX_PIN, LTE_TX_PIN);
}

// Power the modem on.
bool powerOn() {
  if (powered) return true;
  if (!cmd("AT", "OK", 500)) {
    pulsePwrKey();
    bool ok = false;
    for (int i = 0; i < 20 && !ok; i++) ok = cmd("AT", "OK", 1000);
    if (!ok) { Serial.println("LTE: modem not responding"); return false; }
  }
  powered = true;
  cmd("ATE0");
  cmd("AT+CTZU=1");  // keep the clock updated from the mobile network
  cmd(String("AT+CGDCONT=1,\"IP\",\"") + LTE_APN + "\"");
  return true;
}

// Power the modem on and wait until it is registered on the LTE network.
bool up() {
  if (!powerOn()) return false;
  for (int i = 0; i < 30; i++) {  // up to ~60 s for registration
    String r;
    cmd("AT+CEREG?", "OK", 2000, &r);
    if (r.indexOf(",1") >= 0 || r.indexOf(",5") >= 0) return true;  // home or roaming
    delay(1000);
  }
  Serial.println("LTE: not registered");
  return false;
}

// Time from the mobile network (if the carrier sends it), as UTC. False when the modem has no network time.
// Reply: +CCLK: "26/12/03,15:04:05+32"  (local time; the last number is the time zone in quarter hours)
bool networkTime(time_t &utc) {
  String r;
  if (!cmd("AT+CCLK?", "OK", 2000, &r)) return false;
  int p = r.indexOf("+CCLK: \"");
  if (p < 0) return false;
  String v = r.substring(p + 8);
  if (v.length() < 20) return false;
  struct tm t = {};
  t.tm_year = v.substring(0, 2).toInt() + 100;
  t.tm_mon = v.substring(3, 5).toInt() - 1;
  t.tm_mday = v.substring(6, 8).toInt();
  t.tm_hour = v.substring(9, 11).toInt();
  t.tm_min = v.substring(12, 14).toInt();
  t.tm_sec = v.substring(15, 17).toInt();
  if (t.tm_year < 124) return false;  // before 2024: the modem's default, no network time yet
  int zone = v.substring(18).toInt() * 15 * 60;
  if (v[17] == '-') zone = -zone;
  setenv("TZ", "UTC0", 1);
  tzset();
  utc = mktime(&t) - zone;
  return true;
}

void down() {
  if (!powered) return;
  cmd("AT+CPOF", "OK", 5000);  // clean power-off
  powered = false;
}

// POST `body` to `url` with one extra header line (e.g. "X-Device-Key: gnh_..."). Returns the HTTP
// status (or -1) and fills `response`.
int post(const String &url, const String &body, const String &header, String &response) {
  if (!up()) return -1;
  cmd("AT+HTTPTERM", "OK", 1000);  // clear a session left open by an earlier failure
  if (url.startsWith("https://")) {
    // SSL context 0: any TLS version, no certificate check (like Wi-Fi without ROOT_CA_PEM), and
    // SNI on, which Cloudflare and most hosts need to know which site the station wants.
    cmd("AT+CSSLCFG=\"sslversion\",0,4");
    cmd("AT+CSSLCFG=\"authmode\",0,0");
    cmd("AT+CSSLCFG=\"enableSNI\",0,1");
  }
  if (!cmd("AT+HTTPINIT")) return -1;
  cmd("AT+HTTPPARA=\"URL\",\"" + url + "\"");
  if (url.startsWith("https://")) cmd("AT+HTTPPARA=\"SSLCFG\",0");
  cmd("AT+HTTPPARA=\"CONTENT\",\"application/json\"");
  cmd("AT+HTTPPARA=\"USERDATA\",\"" + header + "\"");
  int status = -1;
  if (cmd("AT+HTTPDATA=" + String(body.length()) + ",10000", "DOWNLOAD", 5000)) {
    at.print(body);
    cmd("", "OK", 10000);
    String r;
    if (cmd("AT+HTTPACTION=1", "+HTTPACTION:", 60000, &r)) {
      delay(50);
      while (at.available()) r += (char)at.read();
      int p = r.indexOf("+HTTPACTION:");
      int c1 = r.indexOf(',', p), c2 = r.indexOf(',', c1 + 1);
      status = r.substring(c1 + 1, c2).toInt();
      int len = r.substring(c2 + 1).toInt();
      if (len > 0) {
        String data;
        cmd("AT+HTTPREAD=0," + String(min(len, 1024)), "+HTTPREAD: 0", 5000, &data);
        int s = data.indexOf('{'), e = data.lastIndexOf('}');
        if (s >= 0 && e > s) response = data.substring(s, e + 1);
      }
    }
  }
  cmd("AT+HTTPTERM");
  return status;
}

}  // namespace lte
