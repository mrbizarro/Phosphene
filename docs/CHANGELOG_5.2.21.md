# Phosphene 5.2.21

New:
- Custom themes in Settings -> Appearance: pick from 5 built-in themes (Sloppy Slop default, Flat Clean with no gradients, Paper, Graphite, and Cinema Warm) or create your own palette with flat-mode toggle.

Fixes:
- Pro Hailuo H3 References downloads work again using the verified FenomAI mirror with automatic fallback, and HTTP 403/404 errors are now reported accurately instead of as a dropped connection.
- LTX-2.5 High and High 720p no longer run LTX-2.3 TeaCache coefficients by default, eliminating double-image ghosting.
- Auto-updates now wait safely during queued and running ACE Music tracks, and interrupted ACE Music Python setups recover cleanly without corrupting the environment.
- Voice Library microphone recording works cleanly in the updated macOS app (with audio/mp4 container support and friendly fallback copy).
- Image Studio SAM 2.1 setup reports real readiness errors instead of showing a false ready toast while stuck on Install.
- Dismissing the top quality banner persists cleanly without collapsing Troubleshooting details, and One Shot takes now encode with the requested pixel format.
- Portrait image-to-video Generate with Draft / multi-character setups no longer silently fails form validation.

Mac app: the update arrives by itself the next time the app starts. Pinokio: press Update, then restart.
