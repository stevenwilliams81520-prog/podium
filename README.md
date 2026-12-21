# Mainstage – public speaking coach (iPhone)

Read a speech aloud (built-in library or your own) on a teleprompter that follows your voice, then get scored on:

| Score | What it measures |
|---|---|
| **Expression** | Pitch variation in semitones – the monotone check |
| **Pace** | Words per minute (ideal 130–165) and steadiness |
| **Flow** | Filler words, stumbles/repeats, long mid-sentence hesitations |
| **Pauses** | Whether you breathe at full stops and commas |
| **Volume** | Trailing off at sentence ends, emphasis, overall level |
| **Accuracy** | Words skipped or misread against the script |

All processing is on the phone: Apple speech recognition gives each word's timing, and the app measures pitch (YIN) and loudness from the recording.

## Structure
- `www/` – the app (plain HTML/CSS/JS, no build step)
  - `js/analysis.js` – scoring engine (tested by `npm test`)
  - `js/speeches.js` – built-in speech library
  - `js/native.js` – bridge to the native plugin (with browser fallback)
- `speech-coach-plugin/` – local Capacitor plugin in Swift (recording, live transcript, word timings, keep-screen-awake)
- `ios/` – Capacitor iOS project (Swift Package Manager)
- `codemagic.yaml` – build and upload to TestFlight

## Before the first Codemagic build
1. In App Store Connect create the app with bundle ID **com.stevenwilliams.podium**.
2. Name it **Mainstage: Speech Coach**, then put its Apple ID in `codemagic.yaml` (`APP_STORE_APPLE_ID`).
3. Push to GitHub, add the repo in Codemagic and run **Mainstage iOS → TestFlight**.

Note: Capacitor 9 needs Node 24 (set in `codemagic.yaml`).

## Tuning
The scoring thresholds sit at the top of each score in `analyze()` in `www/js/analysis.js` (e.g. `ramp(pitch.sdSemitones, 0.8, 3.0)` for expression). They're sensible starting points and are worth adjusting after testing with real voices.
