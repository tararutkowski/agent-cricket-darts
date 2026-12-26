/*
 * Agent Cricket Darts — ESP-WROOM-32 (38-pin NodeMCU ESP-32S V1.1) Firmware
 * Board: WIN.MAX WMG08580 (2.54mm pitch membrane ribbons: CON1 = 10 pins, CON2 = 7 pins)
 * IDE:   Arduino IDE 2.x · ESP32 Core 3.x · WiFiManager · ArduinoJson
 *
 * ZERO-SOLDER WIRING (No external resistors needed!):
 *   CON2 (7-pin ribbon)  -> ROW_PINS: GPIO 13, 14, 27, 26, 25, 33, 32
 *   CON1 (10-pin ribbon) -> COL_PINS: GPIO 4, 16, 17, 18, 19, 21, 22, 23, 5, 15
 *   (If CON2 turns out to have 8 pins, add 2 to ROW_PINS and change MATRIX_MAP to [8][10].)
 *
 * TRY IT TODAY (BEFORE YOUR SOCKETS ARRIVE):
 *   1. Flash this sketch to your ESP32 over USB-C.
 *   2. Join the "AgentCricket-Dartboard" Wi-Fi hotspot on your phone to save your home Wi-Fi.
 *   3. Open https://agent-cricket-darts.tararutkowski.workers.dev on your TV or phone.
 *   4. Plug one wire into GPIO 13 (Row 0) and tap it to:
 *        - GPIO 4  (Col 0) -> Double Bullseye!
 *        - GPIO 16 (Col 1) -> Triple 20!
 *        - GPIO 17 (Col 2) -> Triple 19!
 *        - GPIO 18 (Col 3) -> Single 20!
 *      Watch the live Chalkboard TV score update in real time!
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WiFiManager.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// Your live Cloudflare Worker endpoint!
const char* WORKER_HIT_URL = "https://agent-cricket-darts.tararutkowski.workers.dev/api/hit";

// Safe bidirectional GPIOs on 38-pin ESP-WROOM-32 DevKit (internal pull-ups built in)
const uint8_t ROW_PINS[] = { 13, 14, 27, 26, 25, 33, 32 };                  // CON2 (7 pins)
const uint8_t COL_PINS[] = { 4, 16, 17, 18, 19, 21, 22, 23, 5, 15 };        // CON1 (10 pins)

const uint8_t NUM_ROWS = sizeof(ROW_PINS);
const uint8_t NUM_COLS = sizeof(COL_PINS);

// Keep true for wire-testing today AND when calibrating your dartboard segments.
// While true: prints exact (ROW, COL) to Serial Monitor AND sends a demo hit to the TV!
const bool CALIBRATE_MODE = true;

const unsigned long DEBOUNCE_MS = 280;
unsigned long lastHitTime = 0;

struct DartTarget {
  uint8_t value;
  uint8_t mult;
};

// Demo / placeholder mapping used for wire-testing today; we'll fill in your exact
// WIN.MAX WMG08580 calibration map once the two 2.54mm sockets arrive!
DartTarget MATRIX_MAP[7][10] = {
  // Row 0 (GPIO 13) -> quick wire-test targets on Col 0..9:
  { {25, 2}, {20, 3}, {19, 3}, {20, 1}, {18, 3}, {17, 3}, {16, 3}, {15, 3}, {25, 1}, {20, 2} },
  // Row 1 (GPIO 14)
  { {19, 1}, {18, 1}, {17, 1}, {16, 1}, {15, 1}, {14, 1}, {13, 1}, {12, 1}, {11, 1}, {10, 1} },
  // Row 2..6 (filled during 2-minute dartboard calibration)
  { {1, 1},  {2, 1},  {3, 1},  {4, 1},  {5, 1},  {6, 1},  {7, 1},  {8, 1},  {9, 1},  {20, 1} },
  { {1, 2},  {2, 2},  {3, 2},  {4, 2},  {5, 2},  {6, 2},  {7, 2},  {8, 2},  {9, 2},  {10, 2} },
  { {11, 2}, {12, 2}, {13, 2}, {14, 2}, {15, 2}, {16, 2}, {17, 2}, {18, 2}, {19, 2}, {20, 2} },
  { {1, 3},  {2, 3},  {3, 3},  {4, 3},  {5, 3},  {6, 3},  {7, 3},  {8, 3},  {9, 3},  {10, 3} },
  { {11, 3}, {12, 3}, {13, 3}, {14, 3}, {15, 3}, {16, 3}, {17, 3}, {18, 3}, {19, 3}, {20, 3} }
};

WiFiClientSecure secureClient;

void sendHitToWorker(int value, int mult, const char* action = nullptr) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[WiFi] Not connected — skipping POST");
    return;
  }

  HTTPClient http;
  if (!http.begin(secureClient, WORKER_HIT_URL)) {
    Serial.println("[HTTP] begin() failed");
    return;
  }

  http.addHeader("Content-Type", "application/json");
  http.setTimeout(4000);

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
  Serial.printf("[Worker] POST /api/hit -> HTTP %d | %s\n", code, payload.c_str());
  http.end();
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== Agent Cricket Darts ESP32 Booting ===");

  for (uint8_t r = 0; r < NUM_ROWS; r++) {
    pinMode(ROW_PINS[r], OUTPUT);
    digitalWrite(ROW_PINS[r], HIGH);
  }
  for (uint8_t c = 0; c < NUM_COLS; c++) {
    pinMode(COL_PINS[c], INPUT_PULLUP);
  }

  // Skip root CA bundle maintenance for Cloudflare Workers HTTPS endpoint
  secureClient.setInsecure();

  WiFiManager wm;
  wm.setConfigPortalTimeout(180);
  if (!wm.autoConnect("AgentCricket-Dartboard")) {
    Serial.println("Wi-Fi setup timed out — restarting...");
    ESP.restart();
  }

  Serial.print("Wi-Fi Connected! IP: ");
  Serial.println(WiFi.localIP());
  Serial.println("Ready! Tap GPIO 13 (Row 0) to GPIO 4 (Col 0) for a live Double Bull test.");
}

void loop() {
  unsigned long now = millis();
  if (now - lastHitTime < DEBOUNCE_MS) return;

  for (uint8_t r = 0; r < NUM_ROWS; r++) {
    digitalWrite(ROW_PINS[r], LOW);
    delayMicroseconds(50);

    for (uint8_t c = 0; c < NUM_COLS; c++) {
      if (digitalRead(COL_PINS[c]) == LOW) {
        lastHitTime = now;
        DartTarget t = MATRIX_MAP[r][c];

        if (CALIBRATE_MODE) {
          Serial.printf("HIT -> ROW=%d (GPIO %d), COL=%d (GPIO %d) | Sending test: val=%d mult=%d\n",
                        r, ROW_PINS[r], c, COL_PINS[c], t.value, t.mult);
        }
        if (t.value > 0) {
          sendHitToWorker(t.value, t.mult);
        }

        digitalWrite(ROW_PINS[r], HIGH);
        return;
      }
    }
    digitalWrite(ROW_PINS[r], HIGH);
  }
}
