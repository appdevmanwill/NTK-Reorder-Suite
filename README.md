# NTK Reorder Suite v2.0.0

Pro-novice **Rule-Based & Hybrid** voice recorder, live 8-channel instrument/voice mixer, and marathon **Direct-to-Disk** studio for **Windows**, **Linux**, **Android (8.0 to Latest)**, and **PWA**.

## Highlights in v2.0.0

- **Non-Stop 6–12+ Hour Direct-to-Disk Recording:** Unlimited non-stop recording by default (with quick toggle in Session Details & Settings), incremental low-RAM MP3/WAV disk streaming, instant stop/save, live disk hours-remaining gauge, and Android Foreground Service support so recordings stay alive when the screen locks.
- **Smart Auto-Pause / Auto-Resume (VOX):** Optional toggle (off by default) that automatically pauses during prolonged silence and resumes the instant sound returns.
- **Real-Time Auto-Normalizer & Noise Control:** Smooth broadcast-style speech level regulator, hysteresis noise gate, compressor/limiter, A/B dry/wet bypass, and one-click Volume Control bar directly below the recording buttons.
- **6 Equalizer Styles & 6 Live Visualizers:** Switch between Rotary Knobs, Vertical Faders, Interactive Curve Graph, Simple 3-Tone, LED Rack, and Classic EQ — paired with Waveform, Spectrum Bars, LED VU, Ribbon Oscilloscope, Radial Halo, and Minimal visualizers.
- **Live 8-Channel Input Instrument & Voice Balance:** Tone down drums, keyboard, trumpet, bass, or backup singers while recording & monitoring live, with saveable custom studio presets.
- **Compact Mini-Monitor & Global Shortcuts:** Collapse into a tiny studio monitor strip (with Always-on-Top pin, tray guard, and `Ctrl+Shift+R/P/M` shortcuts) plus compact interactive mobile layout.
- **Rule-Based or Hybrid AI + Local Model Scanner:** Switch cleanly between 100% Offline Rule-Based and Hybrid mode in Settings, connect 100% free APIs (Groq, OpenRouter `:free`, Gemini Free, Mistral, Cloudflare AI, Hugging Face) or auto-detected local models (Ollama, LM Studio, LocalAI, Whisper).
- **Targeted Flag/Range Transcription & Spoken-Word Jump Search:** Transcribe specific Start→End or Moment Flag sections, search any spoken word, and click straight to the exact second it started.
- **Flexible Delete & Empty Trash:** Choose whether deleting removes only from the Recorder list or also deletes the actual PC/device file (with *Remember choice* & in-app Empty Trash).

## Commands

```bash
npm install
npm run lint
npm test
npm run build
```

Signed Android release builds read keystore credentials from gitignored `android/keystore.properties` (see [android/keystore.properties.example](android/keystore.properties.example)) or `NTK_KEYSTORE_*` environment variables.
