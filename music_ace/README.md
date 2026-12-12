# ACE Music engine (Phosphene's own MLX code)

Phosphene's own MLX engine for [ACE Music](https://acemusic.ai) V1 Flash by TimeDomain, Inc.
Written by Phosphene from scratch; it learns the method from the publisher's Apache-2.0 inference code and contains none of it.
Checked against the publisher's own code before inclusion: the same plan, score, music tokens and sound at 4-bit and 16-bit
for fixed seeds.

The model files are not part of this repository and are not hosted by Phosphene. The app downloads them from the
publisher's Hugging Face page at a pinned revision, after the user accepts the ACE Music v1 Flash Community License
Agreement. That licence, not this repository's, covers the model files.

Runs in its own Python 3.12 environment (mlx 0.32.5, mlx-lm 0.32.2, transformers 5.27.1), apart from the LTX and
YuE2 environments.

Runner: `python -m ace_music_mlx.run --models DIR --caption TEXT --lyrics-file FILE --duration SECONDS --seed N --bits 4|8|16 --out song.wav`
