# External reliability references — Sep 26, 2026

## Manus hosting behavior

Source: https://manus.im/docs/website-builder/publishing

- **Autoscale** is the published default. It runs on Google Cloud Run, scales from zero to five instances, and documents **cold starts after inactivity**.
- **Reserved** runs one persistent instance and documents **no cold starts**.
- The project status tool does not return the selected hosting mode, so that setting must be verified in the published project controls rather than inferred from a warm preview process.

## Mobile web-video delivery

Sources:
- https://web.dev/learn/performance/video-performance
- https://trac.ffmpeg.org/wiki/Encode/H.264

- Autoplay video begins downloading when discovered, so uncontrolled autoplay harms cellular startup.
- `preload` is only a browser hint; `metadata` avoids whole-file eagerness but does not make the next step ready.
- An intentional next-step preload can provide a smoother sequential onboarding path when only one next clip is requested.
- For silent animated Wren clips, remove the audio stream, use H.264/yuv420p for Safari compatibility, and use `-movflags +faststart` so browser playback can begin before full download.
