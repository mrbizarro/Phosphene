# Phosphene 5.2.27

Fixes:
- MiniMax-H3-Image and MiniMax-H3 now map to ModelScope's `MiniMax/...` repos (with pinned SHA-256 and byte-size checks), accept ModelScope's `LICENSE`, and detect `hf-mirror.com` HTTP 308 redirects back to Hugging Face upfront.
- All remaining official model downloaders (ACE Music V1 Flash, SAM 2.1, H3 live preview, Ming-Image 0.2 Design, Ideogram 4.6 Dev, and H3 speed/restyle adapters) now follow your selected Download source setting.
- Model download conflicts now display the real HTTP 409 reason instead of a generic "busy" alert.
- Synced in-app Pro checkout links to the December 29 Whop plans.

Mac app: the update arrives by itself the next time the app starts. Pinokio: press Update, then restart.
