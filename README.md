# CLIPRUSH Mobile — iPhone PWA

A static, browser-based vertical clip editor. No backend, no subscription, no upload: video processing happens entirely on-device in your browser tab. The files can be hosted as static files, but a secure HTTPS origin is needed for PWA installation and service workers (GitHub Pages is a free option — it hosts only the static app shell, never your video).

## What this build does
- Imports a local video from Files (tap-to-pick or drag & drop).
- Attempts to fetch a direct video URL if its server permits CORS.
- Lets you pick a start time (with ±1s / ±5s nudge buttons) and a 120–180 second duration, clamped automatically to the footage that actually remains.
- Previews the selected range before you commit to rendering.
- Renders a 720×1280 vertical canvas recording in the browser with real-time progress, ETA and a cancel button.
- Keeps the screen awake during rendering (Wake Lock API where supported) and warns before you leave the tab.
- Adds a transparent centre CLIPRUSH watermark with live opacity control.
- Overlays up to three lines of subtitle text, visible live in the preview.
- Optional: mute playback while rendering, or export without an audio track.
- Exports MP4 or WebM depending on browser MediaRecorder support, then hands the file to the Web Share sheet (“Save to Files” on iOS) with a direct download fallback.
- Caches the static application shell as an offline-capable PWA.

## What it does NOT do yet
- No automatic AI highlight selection.
- No automatic speech recognition or timed word-by-word subtitles.
- No downloading of YouTube/TikTok/Instagram watch pages.
- No reliable live-stream recording.
- No background rendering after Safari is closed or suspended.
- No guaranteed MP4 export on every iOS/Safari version.

These are intentionally not claimed as working features. Fully offline AI transcription/highlight selection would require bundling and running substantial local ML models, which this starter does not include.

## Install on iPhone
1. Put the files in a GitHub repository named `cliprush-mobile`.
2. In repository Settings → Pages, publish from the `main` branch and `/ (root)`.
3. Open the generated HTTPS Pages address in Safari.
4. Tap Share → Add to Home Screen.
5. Open CLIPRUSH, choose a video from Files, select a start time and clip length, add subtitle text and render.
6. Keep CLIPRUSH in the foreground until rendering completes.

## Important iOS constraints
- Large source files may exceed available browser memory.
- iOS can suspend browser tabs, interrupting recording — keep the app foregrounded.
- Direct URL loading requires CORS permission from the source host.
- MediaRecorder formats vary by iOS version. The app checks support and uses the first available MP4/WebM format.
- Rendering is real-time: a 150-second clip takes about 150 seconds.
- Browser canvas recording is not a substitute for a native video editor and may not preserve every source metadata/audio feature.

Only process footage you have permission to download, edit and republish.
