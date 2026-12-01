# Phosphene 5.0.101

Fixes:
- Mac app: Move to another drive on the Models page opens the app's Settings again, where you choose the drive for your models. On recent macOS versions the button did nothing.
- Mac app: a Studio update that has finished downloading switches over once nothing is rendering. Before, a paused or waiting model download could keep it at "waiting for render" for good, even with an empty queue.
- Music Video: long songs split into parts no longer stop after 40 minutes while a part is still rendering, and each continued part starts where the previous one ends, without repeating a few words.
- Ming-Image 0.2 Design: if its download folder can't be written (for example, the models folder points at a drive that is unplugged), Phosphene names the folder and the reason instead of saying the download started.

Mac app: the two Mac app fixes come with the app update 5.0.101 (Phosphene > Check for Updates…); the rest arrives by itself the next time the app starts. Pinokio: press Update, then restart.
