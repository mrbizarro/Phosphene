"""Mark a new Pinokio install before engine setup, never an existing library."""
import json
from pathlib import Path


def prepare(root):
    state = root / "state"
    if (root / "ltx-2-mlx" / "env").exists() or (state.exists() and any(state.iterdir())):
        return False
    models = root / "mlx_models"
    if models.exists() and any(models.iterdir()):
        return False
    state.mkdir(parents=True, exist_ok=True)
    (state / "model_choice_pending.json").write_text(json.dumps({"schema": 1}))
    return True


if __name__ == "__main__":
    prepare(Path(__file__).resolve().parents[1])
