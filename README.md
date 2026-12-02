# ARMY – 3D Mobile Battle Royale

Original, mobile-first 3D Battle Royale game built with **Three.js**, **React**, **TypeScript**, **Tailwind CSS**, and a dedicated **Node.js + Express + WebSocket (`ws`)** server.

## Project Structure

```
├── server.ts                         # Authoritative Node.js Express + WebSocket server (/ws, 20Hz)
├── index.html                        # Mobile viewport & PWA/fullscreen meta tags
├── src/
│   ├── App.tsx                       # Game Shell, Main Menu, HUD, Pause, Victory/Standings & Modals
│   ├── components/
│   │   ├── ArmyLogo.tsx              # Bespoke SVG emblem & wordmark
│   │   ├── MiniMap.tsx               # Live tactical canvas minimap (terrain, river, zone, blips)
│   │   ├── MobileControls.tsx        # Virtual joystick, touch-drag camera, fire/ADS/jump/switch/drive
│   │   ├── InventoryModal.tsx        # Ground loot, weapon swap, attachments, armor & healing bag UI
│   │   ├── LobbyModal.tsx            # Human-only online room browser, room code & Server URL config
│   │   └── SettingsAndGuideModal.tsx # Graphics presets, sensitivity, Armory (14 weapons), Deploy guide
│   ├── game/
│   │   ├── types.ts                  # Shared TypeScript models & multiplayer payloads
│   │   ├── weapons.ts                # 14 fictional weapons across 8 categories + 8 attachments + skins
│   │   ├── audio.ts                  # Procedural Web Audio API gunfire, reloads & hitmarkers
│   │   ├── textures.ts               # Procedural CanvasTextures (grass, asphalt, walls, shadows)
│   │   ├── models.ts                 # Multi-part procedural 3D soldiers, weapons, vehicles & loot
│   │   ├── world.ts                  # 480m island terrain, Military Base, Village, Warehouses, Bridges
│   │   └── engine.ts                 # 60fps Three.js simulation, ballistics, bots (offline), vehicles & sync
│   └── multiplayer/
│       └── client.ts                 # WebSocket client with auto-reconnect, ping RTT & server URL override
```

## Dedicated Multiplayer Server Architecture (`/server.ts`)

Online multiplayer in ARMY strictly connects **real human players only (no bot simulation)**:
- **Room Management**: Create Solo/Duo/Squad rooms with unique 6-character codes, browse active lobby rooms, set Ready status, and synchronize team assignments.
- **Authoritative Match State**: Server drives the 3-second deployment countdown (`match_countdown` → `match_started`), 20Hz state snapshots (`state_snapshot`), and win/elimination placement (`match_ended`).
- **Safe Zone Synchronization**: Server executes the 4-phase Blue Zone shrinking schedule (`Phase 1` → `Final Zone`) and deducts out-of-zone health authoritatively.
- **Server-Side Validation & Anti-Cheat**: Validates movement speed bounds (issuing `position_correction` if exceeded), weapon rate-of-fire intervals, directional aim cones, target range, friendly-fire prevention, helmet/armor durability mitigation, single-driver vehicle locking, and loot pickup/drop synchronization.

## Deploying the Dedicated Node.js Server

### Option A: Production Node.js Host (VPS / Railway / Render / Cloud Run)
```bash
npm install
npm run build
NODE_ENV=production PORT=3000 npm start
```
- The server binds `0.0.0.0:${PORT}` and serves both the built game client and the WebSocket endpoint at `/ws` (plus `GET /api/health`).
- Put TLS/HTTPS in front of port `3000` (automatic on Cloud Run, Railway, Render, Fly.io, or via Nginx/Caddy) so mobile browsers and Android APKs connect over encrypted `wss://your-domain.com/ws`.

### Option B: Local Development & Wi-Fi LAN Testing
```bash
npm install
npm run dev
```

## Android Mobile Optimizations

- **Graphics & Battery Controls**: Low / Medium / High presets, Resolution Scale (`65%`, `85%`, `100%`, `125%`), FPS Target (`30 FPS Battery Saver` or `60 FPS Smooth`), Dynamic Shadows toggle, and automatic distance fog/culling scaling.
- **Background Pause**: Switching apps or locking the screen pauses simulation frames and resets delta time so phones avoid background GPU drain and physics jumps.
- **Responsive Landscape UI**: Uses `100dvh`, `env(safe-area-inset-*)` notch/punch-hole margins, portrait rotate prompt, auto landscape-fullscreen entry on play, compact menu layout for short screens, and scalable touch controls (`85%`–`125%`) with Quick Heal, Sprint lock indicator, ADS, Reload, Jump, Crouch, Fire, and Vehicle Drive HUD.

## Connecting Android Devices

### 1. Android Mobile Browsers (Chrome / Edge)
- **Over Public Cloud URL**: Open your deployed `https://...` URL on two or more Android phones, tap **Online Lobby**, create a room on Phone 1, and enter the 6-character Room Code on Phone 2.
- **Over Local Wi-Fi**: Find your computer's LAN IP (e.g. `192.168.1.42`) and open `http://192.168.1.42:3000` on each Android device.
- Mobile touch controls activate automatically on touchscreens (or toggle **Touch HUD** anytime).

### 2. Building & Sideloading an Android APK Without Google Play Store

You do **not** need a Google Play Developer account or Play Store publishing to install and play the APK on Android devices.

#### Step 1: Bundle Web Assets & Configure Android (Pre-Configured Capacitor)
Requires Node.js 18+ and Android Studio (Android SDK Platform Tools & JDK 17). `capacitor.config.json`, `android/`, `public/manifest.json`, PNG icons (`public/pwa-*.png`), and `scripts/configure-android.mjs` are already included:
```bash
npm install
npm run android:prepare
```
You can also bundle the complete source + configured Android project into `/public/downloads/ARMY-Full-Source-Code.zip` via:
```bash
npm run zip:source
```

#### Step 2: Automated Android Manifest & Icon Configuration
`npm run android:prepare` automatically configures `android/app/src/main/AndroidManifest.xml` (`android:screenOrientation="sensorLandscape"`, `android:hardwareAccelerated="true"`, `android:usesCleartextTraffic="true"`), sets `app_name` to `ARMY` and package ID to `com.army.battleroyale`, applies dark fullscreen launch styles, sets `archivesBaseName` to `ARMY-Battle-Royale`, and copies the ARMY launcher icons into `res/mipmap-*`.

#### Step 3A: Build a Debug APK Quickly (CLI)
```bash
cd android
./gradlew assembleDebug
```
Output APK: `android/app/build/outputs/apk/debug/ARMY-Battle-Royale-debug.apk`

#### Step 3B: Build a Self-Signed Release APK (Recommended for Sharing)
Create a personal signing keystore once (no Play Store account needed):
```bash
keytool -genkey -v -keystore army-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias army-key
```
Then in Android Studio (`npx cap open android`): **Build → Generate Signed Bundle / APK → APK → Select `army-release.jks` → release** (gives `android/app/release/ARMY-Battle-Royale-release.apk`).

#### Step 4: Install (Sideload) the APK Directly on Android
- **Via USB / ADB (Fastest)**: Enable *Developer Options → USB Debugging* on the phone and run:
  ```bash
  adb install -r android/app/build/outputs/apk/debug/ARMY-Battle-Royale-debug.apk
  ```
- **Without a PC (Direct File Transfer)**: Copy `ARMY-Battle-Royale-debug.apk` or `ARMY-Battle-Royale-release.apk` to the phone (USB, Google Drive, or local share), tap it in the **Files** app, allow **Install unknown apps** for your file manager/browser, and tap **Install anyway** if Google Play Protect shows an unrecognized-developer prompt.
- Inside the app, open **Online Lobby → Server URL** and enter your deployed Node.js WebSocket server (`wss://your-domain.com/ws` or `ws://192.168.1.42:3000/ws`) to play live with friends.
