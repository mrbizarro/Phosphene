# Phosphene 5.2.22

Fixes:
- LTX-2.5 High renders no longer stop immediately at launch with a missing variable error when checking TeaCache status.
- Speech downloads automatically retry via hf-mirror.com when Hugging Face cannot be reached and no custom HF_ENDPOINT is set, still verifying SHA-256 on every file.
- Speech recovers a missing shared Qwen tokenizer from its sibling pack before loading (with copy fallback across volumes) and finds ffmpeg via LTX_FFMPEG, PATH, /opt/homebrew/bin, and /usr/local/bin.
- ACE Music not installed, Hailuo H3 Fast/Ultra-fast draft add-on missing, Hailuo H3 Extend >60s clip limits, and FLUX 3 reference image limits now report clear setup messages instead of raw failures.

Mac app: the update arrives by itself the next time the app starts. Pinokio: press Update, then restart.
