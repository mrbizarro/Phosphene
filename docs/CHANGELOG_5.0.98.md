# Phosphene 5.0.98

New:
- Hailuo H3 from 16 GB, in two ready-made downloads that share one video model, instead of 75.4 GB:
  - Compact: 38.6 GB. Matches Full quality; start pictures, References and 10 to 15 s clips need no extra download, and no LTX-2.5 is required.
  - Smallest (16 to 48 GB Macs): 23.0 GB when LTX-2.5 is on the Mac (29.7 GB without). Uses a lighter text reader; faces can have less detail. Start pictures, References and 10 to 15 s clips work with it alone, no extra download (picture edits in MiniMax-H3-Image still download the 28.2 GB text encoder once).
  - The download page pre-selects one based on your Mac's memory and free space (Compact on 16 to 48 GB when it fits with 10 GB to spare, Smallest when space is tight); both stay selectable. Macs with 64 GB or more keep Full quality (75.4 GB) pre-selected when it fits.
- Existing installs can switch to Compact or Smallest from the Models page. The new pack downloads and is verified first; then you confirm removing the old files, with the exact space each one frees.
- The first download page puts Hailuo H3 first where the Mac runs it, with the download size, free space needed, what stays on disk and the time for a 5-second clip on Macs like yours.
- LTX-2.5 Standard clips of up to 5 seconds on 24 GB Macs render at up to 1024x576 instead of 768x448 (sharper, takes longer). Quick and Balanced stay at 768x448.
- Report a bug and Contact support include diagnostics by default (Mac, version, models, last 10 jobs, recent error lines), with a checkbox to leave them out and a preview of everything sent. Prompts, pictures, videos, file names and licence keys are never sent.

Fixes:
- Mac app: pasting a licence key in the Studio's Pro window now copies the key, opens the Mac app's own Pro screen to activate it, and tells you where to paste it (previously, activating inside the Studio window did nothing in the Mac app).
- Installing Hailuo H3 the streamed way (about 60 GB free instead of about 100 GB): a dropped connection can no longer write duplicate bytes into a piece; choosing Full precision part-way removes unfinished pieces; writing a part waits for any running render.

Mac app: updates automatically the next time it starts. Pinokio: click Update, then restart.
