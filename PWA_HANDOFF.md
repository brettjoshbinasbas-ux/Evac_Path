# EvacPath PWA Handoff Guide (For Teammates & Coding Agents / Claude Code)

> **Purpose:** Give this file to your coding agent (e.g., Claude Code) on the machine that has access to the physical ESP32 IoT hardware so it can immediately pull the `pwa` branch, build and host the offline-capable PWA locally, and help test live ESP32 alerts without breaking the original code.

---

## 1. Quick Context & Branch Info

- **Fork Repository (where `pwa` lives):** `https://github.com/brettjoshbinasbas-ux/Evac_Path.git` (forked from `https://github.com/CorpuzzzZ/Evac_Path.git`)
- **Branch to use:** `pwa` (branched cleanly off `main` at commit `c217df8`)
- **Rollback safety:** `main` is completely untouched. To fall back at any time, run `git checkout main`.
- **IoT safety guarantee:** **Zero files in `lib/` or `test/` were modified.** All ESP32 polling (`lib/services/evac_source.dart`), status parsing (`lib/models/evac_status.dart`), alarm logic (`lib/state/alarm.dart`), Web Audio siren (`lib/services/alarm_sound_web.dart`), and UI (`lib/screens/evac_screen.dart`) are identical to `main`, and all 14 tests in `test/evac_test.dart` pass unchanged.

### Pull & Switch to the Branch
**From your existing `Evac_Path` folder:**
```bash
git fetch https://github.com/brettjoshbinasbas-ux/Evac_Path.git pwa:pwa
git checkout pwa
```

**Or fresh clone directly onto `pwa`:**
```bash
git clone -b pwa https://github.com/brettjoshbinasbas-ux/Evac_Path.git
```

*(Once hardware testing passes, you can open a Pull Request on GitHub from `brettjoshbinasbas-ux/Evac_Path` (`pwa`) -> `CorpuzzzZ/Evac_Path` (`main`).)*

---

## 2. Current Implementation (File Map)

This is a single-page Flutter Web app (Flutter 3.50.x / Dart 3.14.x, `sdk: ^3.13.5`) that polls the ESP32's `/status` endpoint over HTTP every 2 seconds and sounds a Web Audio two-tone siren when a hazard is reported.

### Files Added / Updated on Branch `pwa`
| File | Role |
| --- | --- |
| `web/manifest.json` | Web App Manifest (`EvacPath`, `display: "standalone"`, `background_color: "#FFF8F2"`, `theme_color: "#FFFFFF"`, regular + maskable icons). |
| `web/icons/Icon-192.png`, `Icon-512.png`, `Icon-maskable-192.png`, `Icon-maskable-512.png`, `apple-touch-icon.png`, `web/favicon.png` | Custom EvacPath red-orange (`#C8203A` -> `#D9480F`) exit icons replacing the default Flutter logo. |
| `web/sw.js` | Custom offline-first Service Worker built for Flutter 3.50's `precache_manifest.json` (Flutter 3.50's generated `flutter_service_worker.js` is now a self-unregistering stub). **Strictly bypasses** non-GET requests, cross-origin requests (the ESP32), `/status`, and `sw.js` so ESP32 polling is never cached or intercepted. |
| `web/index.html` | Mobile-native PWA meta tags (`viewport-fit=cover`, `interactive-widget=resizes-content`, zoom kept accessible, iOS standalone tags, `theme-color`), baseline CSS (`overscroll-behavior: none`, `-webkit-tap-highlight-color: transparent`, `-webkit-text-size-adjust: 100%`), `#FFF8F2` loading splash screen, and `sw.js` registration (also unregisters any leftover `flutter_service_worker.js`). |
| `tools/serve_pwa.mjs` | Zero-dependency Node.js local static server for `build/web` with Flutter 3.50-compliant `Cache-Control` headers (`no-cache` for `index.html`, `flutter_bootstrap.js`, `sw.js`, `precache_manifest.json`, `manifest.json`; `immutable` for content-hashed files; `max-age=86400` for local `canvaskit/*`). |
| `netlify.toml` | Optional Netlify static hosting config (`publish = "build/web"` + matching `Cache-Control` headers). |

### Untouched Core IoT Files (Do Not Break)
- `lib/services/evac_source.dart` — Default address `192.168.4.1`, polls `http://<address>/status` every 2s (3s timeout), marks `LinkState.connectionLost` after 7s without a valid answer while preserving the last good report.
- `lib/models/evac_status.dart` — Expects JSON `{"haz": true|false, "on": ["SENSOR_ID", ...]}`. Rejects malformed payloads cleanly.
- `lib/state/alarm.dart` & `lib/services/alarm_sound_web.dart` — Two-tone Web Audio siren (880 / 660 Hz). `Silence alarm` silences currently reporting sensors; a new sensor ID in `"on"` re-triggers the alarm; `"haz": false` resets.

---

## 3. Prerequisites, Build & Run Commands

### Prerequisites
- **Flutter SDK** compatible with `pubspec.yaml` (`sdk: ^3.13.5`, tested on Flutter `3.50.1` / Dart `3.14.0`).
- **Node.js** (built-in modules only; no `npm install` needed).
- *(Optional, for Android phone testing)* **Android `adb`** with USB debugging enabled on the phone.

### Step-by-Step Build & Run
1. **Verify existing IoT tests pass:**
   ```bash
   flutter test
   ```
   Expected: all 14 tests in `test/evac_test.dart` pass.

2. **Build the offline PWA bundle (BOTH flags are required):**
   ```bash
   flutter build web --release --no-web-resources-cdn --web-content-hash
   ```
   - `--no-web-resources-cdn` bundles CanvasKit and fonts locally (~40.6 MB total in `build/web`; `main.dart.<hash>.js` is ~2.4 MB) so the app boots with **zero internet** on the ESP32 `"EvacPath"` Wi-Fi.
   - `--web-content-hash` emits `build/web/precache_manifest.json`, which `web/sw.js` reads to precache all app files offline.

3. **Start the local PWA server:**
   ```bash
   node tools/serve_pwa.mjs
   ```
   *(Default port is `8080`. Override with `node tools/serve_pwa.mjs --port 8081` or `PORT=8081`.)*

---

## 4. Hardware Testing Playbook (With the ESP32)

### Method A — Laptop Connected to `"EvacPath"` Wi-Fi (Fastest)
1. Connect the laptop to the ESP32 Wi-Fi network (`"EvacPath"`, no internet required).
2. Run `node tools/serve_pwa.mjs`.
3. Open `http://localhost:8080` in Chrome or Edge.
   - `http://localhost` is a browser **Secure Context**, so the Service Worker and PWA **Install** button work natively.
   - Because the page is `http://` and the ESP32 is `http://192.168.4.1/status`, there is **no Mixed Content block**.
4. Install the app from the browser address bar to test standalone PWA mode.

### Method B — Android Phone (Real Standalone PWA, Wireless After 1-Time USB Install)
1. Connect the Android phone to the laptop via USB (USB debugging enabled).
2. Run:
   ```bash
   adb reverse tcp:8080 tcp:8080
   ```
3. Make sure `node tools/serve_pwa.mjs` is running on the laptop.
4. On the phone in Chrome, open `http://localhost:8080`, wait ~2 seconds for `sw.js` to finish precaching, and tap **Install app** (Add to Home Screen).
5. **Unplug the USB cable** and connect the phone to the `"EvacPath"` Wi-Fi.
6. Launch the installed **EvacPath** icon from the phone's Home Screen:
   - The app boots completely offline from the phone's Service Worker cache.
   - Because its origin is `http://localhost:8080`, it polls `http://192.168.4.1/status` directly over Wi-Fi with **zero Mixed Content errors**.

### Expected ESP32 `/status` Contract (Important for CORS!)
The ESP32 web server at `http://192.168.4.1/status` must return:
- **HTTP Status:** `200 OK`
- **Headers:**
  - `Content-Type: application/json`
  - `Access-Control-Allow-Origin: *` **(REQUIRED for any browser/PWA origin like `http://localhost:8080` to read the response!)**
- **Body examples:**
  - All clear: `{"haz": false, "on": []}`
  - Hazard active: `{"haz": true, "on": ["MQ1", "V10"]}`

> **CORS Troubleshooting:** If opening `http://192.168.4.1/status` directly in a browser tab shows valid JSON, **but** the EvacPath PWA says `Cannot reach the ESP32 at 192.168.4.1`, open DevTools Console — if you see a CORS error, add `server.sendHeader("Access-Control-Allow-Origin", "*");` on the ESP32 `/status` handler.

### Real-Hardware Verification Checklist
- [ ] **Initial link:** Status pill shows `LIVE` and card turns green **`All clear`** only after the ESP32 responds with `{"haz": false}`.
- [ ] **Audio unlock:** Tap **`Turn on alarm sound for this page`** before a hazard (browsers block Web Audio autoplay until a user tap).
- [ ] **Hazard trigger:** Trigger a sensor on the ESP32 -> screen turns red (**`EVACUATE`** / *"Follow the LED lights to the nearest exit."*) and the two-tone siren plays.
- [ ] **Silence & re-trigger:** Tap **`Silence alarm`** -> siren stops while `EVACUATE` remains visible; trigger a **second** sensor -> siren starts again automatically.
- [ ] **All clear reset:** Clear all sensors -> returns to green **`All clear`** and stops siren.
- [ ] **Connection lost:** Power off ESP32 or disconnect Wi-Fi -> after ~7 seconds, shows **`CONNECTION LOST`** (never falsely shows `All clear`; if a hazard was active, keeps showing the last `EVACUATE` report with a connection-lost notice).
- [ ] **Custom ESP32 IP:** Tap the settings gear icon -> test & save a different IP if your ESP32 is not at `192.168.4.1`.
- [ ] **Mobile-native PWA check (on real phone):** Home-screen launch opens fullscreen without browser URL bar, respects notch/safe areas, no accidental pull-to-refresh, and cold-starts offline while on `"EvacPath"` Wi-Fi.

---

## 5. Guardrails & Pitfalls for Coding Agents (Claude Code)

1. **Why we use local hosting instead of Netlify / Cloudflare Tunnel / ngrok for ESP32 testing:**
   - Netlify, Cloudflare Quick Tunnel (`npx cloudflared tunnel --url http://localhost:8080`), and ngrok all serve over **`https://`**.
   - Mobile browsers (Chrome Android, Safari iOS) **block** an `https://` page/PWA from calling plain `http://192.168.4.1/status` (**Mixed Content** + Private Network Access), even when running offline from cache.
   - Use `tools/serve_pwa.mjs` (`http://localhost:8080`) for plain-HTTP ESP32 testing. Only use HTTPS hosting if the ESP32 (or a proxy on the same HTTPS origin) also serves `/status` over HTTPS.
2. **Never modify `main`:** Keep all fixes or experiments on `pwa` (or a new branch off `pwa`).
3. **Never cache `/status` or cross-origin traffic in `web/sw.js`:** The IoT safety guard at the top of the `fetch` listener in `web/sw.js` must remain intact.
4. **Always rebuild with both flags:** `flutter build web --release --no-web-resources-cdn --web-content-hash`. Dropping `--no-web-resources-cdn` breaks offline boot on `"EvacPath"` Wi-Fi; dropping `--web-content-hash` removes `precache_manifest.json`.
5. **Pre-existing analyzer notices:** `flutter analyze` on Flutter 3.50 reports 4 `info` deprecation notices on `package:flutter/material.dart` in `lib/` and `test/`. These are pre-existing from `main` — do not refactor `lib/` unless explicitly asked.
