# NTK Reorder Suite

Offline-first voice recorder, 8-channel audio studio, and workplace notes app available as a Progressive Web App (PWA), Windows Installer/Portable desktop app, Linux `.deb`/Portable app, and Android 8.0+ APK.

Core recording, live headphone monitoring, 7-band EQ, 8-channel stem isolation, power-outage disk auto-save, WAV/MP3/WebM encoding, waveform trimming, speech segment detection, and rule-based workplace notes run 100% locally with zero internet or API keys required.

## Key Capabilities

- **Self-Sufficient Multi-Platform Targets:**
  - Windows Installer (`.exe`) and zero-install Windows Portable (`.exe`, optional adjacent `NTK-Data` USB mode).
  - Linux Debian/Ubuntu `.deb` package and portable `.tar.gz` bundle.
  - Android APK supporting Android 8.0 (API 26) through latest Android (API 36).
  - Installable offline PWA + standalone local server (`npm run start:offline`).
- **Power-Outage Auto-Save & Editable Moment Flags:**
  - Streams live audio to local storage (`fsync` every 2 seconds on desktop; flash `FileDescriptor.sync()` + IndexedDB chunk log on Android) so sudden shutdowns or power cuts trigger a one-click recovery banner on relaunch.
  - Displays your active auto-save folder path with one-click **Open Folder** and **Change** controls.
  - Supports adding, editing, and deleting Moment Flags both during recording and after saving.
- **Selectable Recording Format & Persistent Preferences:**
  - Choose `MP3`, `WAV`, or `WebM` directly before recording.
  - Automatically remembers your recording format, 7-band EQ curve, presets, live monitor level, microphone selection, auto-save folder, theme (`System` / `Light` / `Dark`), playback speed, and dictation preferences across launches.
- **Smooth Live Headphone Monitoring & 8-Channel Mixer:**
  - Interactive-latency monitoring with RMS hysteresis noise gate, soft vocal compressor, `-1.5 dB` limiter, bypassed WebRTC voice-chopping filters, and stereo Mid/Side upmixing.
  - **8-Channel Individual Sound Mixer** (`Lead Voice`, `Backup Voice`, `Drums`, `Bass`, `Keyboard / Piano`, `Trumpet / Brass`, `Guitar`, `Other / Room`) with Solo/Mute, `Low` toggles, and deterministic offline export.
- **Optional Online AI Mode (Off by Default):**
  - Enable inside **Manage** when internet and API keys are supplied for multi-provider rotation (`Groq`, `Deepgram`, `AssemblyAI`, `Cerebras`, `Cloudflare AI`, `Mistral`, `OpenRouter`, `Gemini`, custom HTTPS OpenAI-compatible endpoints, and Hugging Face Gradio Demucs Spaces).

## Prerequisites & Commands

- **Node.js** `20+` (or `22+`) and **npm**
- **Android builds:** JDK 21 and Android SDK (API 36). Signed release APKs read credentials from gitignored `android/keystore.properties` (copy [android/keystore.properties.example](android/keystore.properties.example)) or `NTK_KEYSTORE_*` environment variables.

```bash
# 1. Install dependencies
npm install

# 2. Run development server (Vite + Express on http://localhost:3000)
npm run dev

# 3. Typecheck & unit tests
npm run lint
npm test

# 4. Build production client PWA + bundled Node server
npm run build

# 5. Start full optional server or zero-dependency offline server
npm start
npm run start:offline
```

## Optional Production Security Configuration

When hosting over a network, configure optional environment variables (see [.env.example](.env.example)):

- `ADMIN_ACCESS_TOKEN`: Protects mutating `/api/config/*` and `/api/keys*` routes with timing-safe `X-Admin-Token` authentication.
- `CONFIG_ENCRYPTION_KEY`: Supplies the passphrase for AES-256-GCM encryption of optional provider keys saved in `data/config.json`.
- `APP_URL`: Sets your canonical origin for CSRF Origin checks.
