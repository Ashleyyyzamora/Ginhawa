// Wi-Fi without reflashing. The station remembers up to MAX_NETWORKS networks (in flash) and joins the
// strongest one in range. To add or remove one, use the station's setup hotspot "Ginhawa-Setup-XXXX":
//   - it opens by itself for SETUP_PORTAL_MS after power-on when no saved network is in range, and
//   - any time the BOOT button on the ESP32 board is held for 3 seconds.
// Join it with a phone: a sign-in page opens (or open http://192.168.4.1). Pick the network, type its
// password and tap Save. Measuring keeps running while the hotspot is open; readings taken while
// offline are kept and uploaded once the station is back on Wi-Fi.
#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiMulti.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <utility>
#include "config.h"

namespace wifisetup {

const int MAX_NETWORKS = 5;
const int BOOT_PIN = 0;  // the DevKit's BOOT button (pressed = LOW)

struct Net {
  String ssid, pass;
};
Net nets[MAX_NETWORKS];
int netCount = 0;
Preferences store;
WiFiMulti *multi = nullptr;

WebServer server(80);
DNSServer dns;
bool portalOn = false;
unsigned long portalUntil = 0, bootPressedAt = 0;
String apName, lastResult;

bool connected() { return WiFi.status() == WL_CONNECTED; }
bool portalActive() { return portalOn; }

// ---------------------------------------------------------------- saved networks

void rebuildMulti() {
  delete multi;
  multi = new WiFiMulti();
  for (int i = 0; i < netCount; i++) multi->addAP(nets[i].ssid.c_str(), nets[i].pass.c_str());
}

void load() {
  netCount = constrain(store.getInt("n", 0), 0, MAX_NETWORKS);
  for (int i = 0; i < netCount; i++) {
    nets[i].ssid = store.getString(("s" + String(i)).c_str(), "");
    nets[i].pass = store.getString(("p" + String(i)).c_str(), "");
  }
}

void save() {
  store.putInt("n", netCount);
  for (int i = 0; i < MAX_NETWORKS; i++) {
    String s = "s" + String(i), p = "p" + String(i);
    if (i < netCount) {
      store.putString(s.c_str(), nets[i].ssid);
      store.putString(p.c_str(), nets[i].pass);
    } else {
      store.remove(s.c_str());
      store.remove(p.c_str());
    }
  }
  rebuildMulti();
}

// Adds a network (or updates its password) as the newest; the oldest is dropped when the list is full.
void remember(const String &ssid, const String &pass) {
  int at = -1;
  for (int i = 0; i < netCount; i++)
    if (nets[i].ssid == ssid) at = i;
  if (at < 0) at = netCount < MAX_NETWORKS ? netCount++ : MAX_NETWORKS - 1;
  for (int i = at; i > 0; i--) nets[i] = nets[i - 1];
  nets[0] = {ssid, pass};
  save();
}

void forget(const String &ssid) {
  int j = 0;
  for (int i = 0; i < netCount; i++)
    if (nets[i].ssid != ssid) nets[j++] = nets[i];
  netCount = j;
  save();
}

// ---------------------------------------------------------------- connecting

// Joins the strongest saved network in range. Blocks for up to ~10 s.
bool connect() {
  if (connected()) return true;
  if (!netCount) return false;
  WiFi.mode(portalOn ? WIFI_AP_STA : WIFI_STA);
  Serial.print("Wi-Fi: looking for a saved network...");
  bool ok = multi->run(10000) == WL_CONNECTED;
  if (ok) Serial.printf(" connected to %s, IP %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
  else Serial.println(" none in range");
  return ok;
}

// Radio off while uploads go over 4G (saves power), unless the setup hotspot is open. LTE builds only.
void sleepRadio() {
  if (portalOn) return;
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
}

// ---------------------------------------------------------------- setup page

String esc(const String &s) {
  String o;
  for (char c : s) {
    switch (c) {
      case '&': o += "&amp;"; break;
      case '<': o += "&lt;"; break;
      case '>': o += "&gt;"; break;
      case '"': o += "&quot;"; break;
      case '\'': o += "&#39;"; break;
      default: o += c;
    }
  }
  return o;
}

const char PAGE_HEAD[] PROGMEM = R"(<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Ginhawa station setup</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:20px;background:#0e100e;color:#eee;max-width:480px}
h1{font-size:1.4em;margin:0 0 6px}.c{background:#1b1f1b;border-radius:14px;padding:14px;margin:14px 0}
label{display:block;margin:12px 0 4px;font-size:.9em;color:#bcb}input,select,button{width:100%;padding:12px;
border-radius:10px;border:1px solid #333;background:#111;color:#eee;font-size:1em;box-sizing:border-box}
button{background:#0f766e;border:0;color:#fff;font-weight:700;margin-top:14px}.m{color:#9a9;font-size:.9em}
.r{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:6px 0}.r form{margin:0}
.r button{width:auto;padding:8px 14px;margin:0;background:#5b1d1d}</style></head><body>)";

void sendPage() {
  portalUntil = millis() + SETUP_PORTAL_MS;  // someone is using it: keep it open
  int found = WiFi.scanNetworks();
  // Strongest first, each name once, hidden networks left out.
  int order[40], n = 0;
  for (int i = 0; i < found && n < 40; i++) {
    if (WiFi.SSID(i).length() == 0) continue;
    bool dup = false;
    for (int k = 0; k < n; k++)
      if (WiFi.SSID(order[k]) == WiFi.SSID(i)) dup = true;
    if (!dup) order[n++] = i;
  }
  for (int a = 0; a < n; a++)
    for (int b = a + 1; b < n; b++)
      if (WiFi.RSSI(order[b]) > WiFi.RSSI(order[a])) std::swap(order[a], order[b]);

  String h = FPSTR(PAGE_HEAD);
  h += "<h1>Ginhawa station setup</h1><p class=m>" + esc(apName) + ". ";
  h += connected() ? "Connected to <b>" + esc(WiFi.SSID()) + "</b>."
                   : String(LTE_ENABLED ? "Not on Wi-Fi now (uploads use 4G)." : "Not connected to Wi-Fi. Add a network below.");
  h += "</p>";
  if (lastResult.length()) h += "<div class=c>" + lastResult + "</div>";

  h += "<div class=c><form method=post action=/save><label>Wi-Fi network</label><select name=ssid>";
  for (int k = 0; k < n; k++) {
    int i = order[k];
    String bars = WiFi.RSSI(i) > -60 ? "strong" : WiFi.RSSI(i) > -75 ? "good" : "weak";
    bool open = WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
    h += "<option value=\"" + esc(WiFi.SSID(i)) + "\">" + esc(WiFi.SSID(i)) + " (" + bars + (open ? ", open" : "") +
         ")</option>";
  }
  if (!n) h += "<option value=\"\">No networks found</option>";
  h += "</select><label>Or type the name of a hidden network</label>"
       "<input name=other autocapitalize=off autocorrect=off placeholder=\"(optional)\">"
       "<label>Password</label><input name=pass type=password placeholder=\"leave empty if the network has none\">"
       "<button>Save and connect</button></form></div>";

  h += "<div class=c><b>Saved networks</b>";
  for (int i = 0; i < netCount; i++) {
    h += "<div class=r><span>" + esc(nets[i].ssid) + "</span><form method=post action=/forget>"
         "<input type=hidden name=ssid value=\"" + esc(nets[i].ssid) + "\"><button>Remove</button></form></div>";
  }
  if (!netCount) h += "<p class=m>None yet.</p>";
  h += "</div><p class=m>The station remembers up to 5 networks and joins the strongest one in range. "
       "If your phone disconnects after saving, the station has probably joined the Wi-Fi.</p></body></html>";
  WiFi.scanDelete();
  server.send(200, "text/html", h);
}

void backToPage() {
  server.sendHeader("Location", "/", true);
  server.send(303, "text/plain", "");
}

void handleSave() {
  portalUntil = millis() + SETUP_PORTAL_MS;
  String ssid = server.arg("other");
  ssid.trim();
  if (!ssid.length()) ssid = server.arg("ssid");
  String pass = server.arg("pass");
  if (!ssid.length() || ssid.length() > 32 || pass.length() > 64 || (pass.length() > 0 && pass.length() < 8)) {
    lastResult = "Check the network name and the password (8 to 64 characters, or empty for an open network).";
  } else {
    remember(ssid, pass);
    WiFi.disconnect();  // try the updated list now
    lastResult = connect() ? "Saved. Connected to <b>" + esc(WiFi.SSID()) + "</b>."
                           : "Saved <b>" + esc(ssid) +
                                 "</b>, but couldn't connect right now. Check the password; the station keeps "
                                 "trying whenever that network is in range.";
  }
  backToPage();
}

void handleForget() {
  portalUntil = millis() + SETUP_PORTAL_MS;
  String ssid = server.arg("ssid");
  forget(ssid);
  lastResult = "Removed <b>" + esc(ssid) + "</b>.";
  backToPage();
}

// Phones check for a sign-in page by loading some address: send every unknown address to the setup page.
void handleOther() {
  server.sendHeader("Location", "http://" + WiFi.softAPIP().toString() + "/", true);
  server.send(302, "text/plain", "");
}

// ---------------------------------------------------------------- hotspot

void openPortal() {
  if (!portalOn) {
    WiFi.mode(WIFI_AP_STA);
    if (strlen(SETUP_PASSWORD) >= 8) WiFi.softAP(apName.c_str(), SETUP_PASSWORD);
    else WiFi.softAP(apName.c_str());
    dns.start(53, "*", WiFi.softAPIP());
    server.begin();
    portalOn = true;
    lastResult = "";
    Serial.printf("Setup hotspot \"%s\" is open: join it with a phone (or open http://%s)\n", apName.c_str(),
                  WiFi.softAPIP().toString().c_str());
  }
  portalUntil = millis() + SETUP_PORTAL_MS;
}

void closePortal() {
  server.stop();
  dns.stop();
  WiFi.softAPdisconnect(true);
  portalOn = false;
  if (!connected()) WiFi.mode(WIFI_OFF);
  Serial.println("Setup hotspot closed");
}

void begin(const String &name) {
  apName = name;
  pinMode(BOOT_PIN, INPUT_PULLUP);
  WiFi.persistent(false);  // the list below is the only place networks are stored
  store.begin("wifi", false);
  load();
  // The network written in config.h (if any) is the first saved network.
  if (!netCount && strlen(WIFI_SSID) && strcmp(WIFI_SSID, "your-wifi") != 0) remember(WIFI_SSID, WIFI_PASSWORD);
  rebuildMulti();
  server.on("/", HTTP_GET, sendPage);
  server.on("/save", HTTP_POST, handleSave);
  server.on("/forget", HTTP_POST, handleForget);
  server.onNotFound(handleOther);
}

// Call often: serves the setup page and watches the BOOT button.
void loop() {
  if (digitalRead(BOOT_PIN) == LOW) {
    if (!bootPressedAt) bootPressedAt = millis() | 1;
    else if (millis() - bootPressedAt > 3000 && !portalOn) openPortal();
  } else {
    bootPressedAt = 0;
  }
  if (!portalOn) return;
  dns.processNextRequest();
  server.handleClient();
  if ((long)(millis() - portalUntil) > 0) closePortal();
}

}  // namespace wifisetup
