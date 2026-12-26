/*
 * Agent Cricket Darts — ESP-WROOM-32 (38-pin NodeMCU ESP-32S V1.1) Starter Firmware
 * Uses WiFiManager + ArduinoJson + HTTPClient (Arduino IDE 2.x, ESP32 Core 3.x)
 *
 * Once you open the back of the WIN.MAX WMG08580 and count the ribbon pins,
 * update ROW_PINS / COL_PINS below and run CALIBRATE_MODE = true once to print
 * every (row, col) pair as you press each segment!
 */

#include <WiFi.h>
#include <WiFiManager.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// Set to your deployed Cloudflare Worker URL (e.g. https://agent-cricket-darts.yourname.workers.dev)
const char* WORKER_HIT_URL = "https://agent-cricket-darts.YOUR-SUBDOMAIN.workers.dev/api/hit";

// Safe non-strapping GPIOs on 38-pin ESP-WROOM-32 DevKit
// Example 7x10 layout (we will adjust once we see your ribbon photo!)
const uint8_t ROW_PINS[] = { 13, 14, 27, 26, 25, 33, 32 };
const uint8_t COL_PINS[] = { 4, 16, 17, 18, 19, 21, 22, 23, 5, 15 };
const uint8_t BTN_NEXT_PIN = 34; // Reuse the dartboard's front START button (add 10k pull-up)

const uint8_t NUM_ROWS = sizeof(ROW_PINS);
const uint8_t NUM_COLS = sizeof(COL_PINS);

// Set true during first-time wiring to print (row, col) in Serial Monitor as you press segments
const bool CALIBRATE_MODE = true;
const unsigned long DEBOUNCE_MS = 260;
unsigned long lastHitTime = 0;

struct DartTarget { uint8_t value; uint8_t mult; };
// Populated after calibration
DartTarget MATRIX_MAP[7][10];

void sendHitToWorker(int value, int mult, const char* action = nullptr) {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  http.begin(WORKER_HIT_URL);
  http.addHeader("Content-Type", "application/json");

  JsonDocument doc;
  if (action != nullptr) {
    doc["action"] = action;
  } else {
    doc["value"] = value;
    doc["mult"] = mult;
  }

  String payload;
  serializeJson(doc, payload);
  int code = http.POST(payload);
  Serial.printf("POST /api/hit -> %d (%s)\n", code, payload.c_str());
  http.end();
}

void setup() {
  Serial.begin(115200);
  delay(200);

  for (uint8_t r = 0; r < NUM_ROWS; r++) {
    pinMode(ROW_PINS[r], OUTPUT);
    digitalWrite(ROW_PINS[r], HIGH);
  }
  for (uint8_t c = 0; c < NUM_COLS; c++) {
    pinMode(COL_PINS[c], INPUT_PULLUP);
  }

  WiFiManager wm;
  wm.autoConnect("AgentCricket-Dartboard");
  Serial.println("Connected! Agent Cricket Dartboard online.");
}

void loop() {
  unsigned long now = millis();
  if (now - lastHitTime < DEBOUNCE_MS) return;

  for (uint8_t r = 0; r < NUM_ROWS; r++) {
    digitalWrite(ROW_PINS[r], LOW);
    delayMicroseconds(40);

    for (uint8_t c = 0; c < NUM_COLS; c++) {
      if (digitalRead(COL_PINS[c]) == LOW) {
        lastHitTime = now;
        if (CALIBRATE_MODE) {
          Serial.printf("SEGMENT PRESSED -> ROW=%d (GPIO %d), COL=%d (GPIO %d)\n", r, ROW_PINS[r], c, COL_PINS[c]);
        } else {
          DartTarget t = MATRIX_MAP[r][c];
          if (t.value > 0) sendHitToWorker(t.value, t.mult);
        }
        digitalWrite(ROW_PINS[r], HIGH);
        return;
      }
    }
    digitalWrite(ROW_PINS[r], HIGH);
  }
}
