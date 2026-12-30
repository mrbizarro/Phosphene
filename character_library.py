"""Picture-first characters in the existing models/characters cache."""
import json
from pathlib import Path
import shutil
import uuid


def saved_characters(root: Path) -> list[dict]:
    records = []
    for path in sorted(root.glob('*/bundle.json')):
        try:
            bundle = json.loads(path.read_text())
            if not bundle.get('picture_character'):
                continue
            cid = path.parent.name
            pictures = []
            for name in bundle.get('pictures', []):
                picture = (path.parent / name).resolve()
                if not picture.is_relative_to(path.parent.resolve()):
                    raise ValueError('Invalid character picture')
                pictures.append(str(picture))
            records.append(dict(bundle, id=cid, trigger=cid, face_lora_path=None,
                                audio_lora_path=None, has_voice=bool(bundle.get('voice_id')),
                                sample_image_path=pictures[0] if pictures else None,
                                sample_image_url=f'/characters/{cid}/preview' if pictures else None,
                                pictures=pictures, ltx_compatible=True))
        except (OSError, ValueError, TypeError):
            continue
    return records


def create_character(root: Path, name: str, pictures: list[bytes], voice_id: str = '') -> dict:
    """Publish only after every picture decodes; never overwrite a character."""
    from PIL import Image, ImageOps
    from io import BytesIO
    name = name.strip()
    if not name or len(name) > 100:
        raise ValueError('Give the character a name (up to 100 characters)')
    if len(pictures) > 3:
        raise ValueError('Choose up to three pictures')
    cid = 'char' + uuid.uuid4().hex[:12].translate(str.maketrans('0123456789', 'ghijklmnop')) + 'trn'
    folder = root / cid
    folder.mkdir(parents=True)
    try:
        paths = []
        for i, data in enumerate(pictures):
            with Image.open(BytesIO(data)) as source:
                source.load()
                picture = ImageOps.exif_transpose(source).convert('RGB')
                target = folder / ('avatar.png' if i == 0 else f'picture{i + 1}.png')
                picture.save(target)
                paths.append(target.name)
        record = dict(name=name, picture_character=True, pictures=paths, voice_id=voice_id)
        (folder / 'bundle.json').write_text(json.dumps(record, ensure_ascii=False) + '\n')
        return dict(record, id=cid, trigger=cid)
    except Exception:
        shutil.rmtree(folder)
        raise


def update_character_pictures(root: Path, character_id: str, pictures: list[bytes], voice_id: str | None = None) -> dict:
    """Attach or replace up to 3 multi-angle pictures on an existing character bundle
    (trained LoRA or picture-first) without disturbing face/voice LoRA metadata."""
    from PIL import Image, ImageOps
    from io import BytesIO
    import re
    cid = str(character_id or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', cid):
        raise ValueError('Invalid character ID')
    if not 1 <= len(pictures) <= 3:
        raise ValueError('Choose one to three pictures')
    folder = root / cid
    folder.mkdir(parents=True, exist_ok=True)
    bundle_path = folder / 'bundle.json'
    bundle = {}
    if bundle_path.is_file():
        try:
            bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
        except (OSError, json.JSONDecodeError):
            bundle = {}
    # Decode all pictures first so invalid bytes never half-write the bundle.
    decoded = []
    for data in pictures:
        with Image.open(BytesIO(data)) as source:
            source.load()
            decoded.append(ImageOps.exif_transpose(source).convert('RGB'))
    paths = []
    for i, picture in enumerate(decoded):
        name = 'avatar.png' if i == 0 else f'picture{i + 1}.png'
        tmp = folder / (name + '.tmp.png')
        picture.save(tmp, format='PNG')
        tmp.replace(folder / name)
        paths.append(name)
    for stale in ('picture2.png', 'picture3.png'):
        if stale not in paths:
            (folder / stale).unlink(missing_ok=True)
    bundle['pictures'] = paths
    if voice_id is not None:
        bundle['voice_id'] = voice_id
    tmp_b = bundle_path.with_suffix('.json.tmp')
    tmp_b.write_text(json.dumps(bundle, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    tmp_b.replace(bundle_path)
    return dict(bundle, id=cid, trigger=bundle.get('trigger') or cid,
                pictures=[str((folder / n).resolve()) for n in paths])
