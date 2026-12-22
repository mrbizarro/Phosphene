# Phosphene 5.2.19

Fixes:
- LTX clips no longer get stuck while saving on slower Macs. The part that writes the video file filled a message buffer nobody read, and froze after about four minutes. It showed on 8 to 24 GB Macs with long or large clips.
- If saving a clip does stop, Phosphene closes the file and tries once more, or tells you what happened. The log shows progress every minute.
- Images Beta is translated in every Studio language (673 texts in 11 languages). A release with a missing translation is now refused.
- The Pro time on the Hailuo H3 High Best button is corrected. It was too short.

Mac app: the update arrives by itself the next time the app starts. Pinokio: press Update, then restart.
