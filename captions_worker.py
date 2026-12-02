"""Isolated caption subprocess. No models are loaded in the web server."""
import json
import sys
from pathlib import Path
import captions


def run(request):
    if request['op'] == 'make':
        if request.get('smart'):
            import _ps
            return _ps.captions('make', request)
        return captions.plain(request['clip'])
    if request.get('smart'):
        import _ps
        return _ps.captions('export', request)
    doc = request['document']
    # Free exports use the server's recognition document, not submitted smart cues.
    cues = captions.write_exports(doc, request['out'])
    if request.get('burn'):
        captions.burn(request['clip'], cues, request['out'] + '.mp4', style=captions.STYLES['plain'])
    return {'ok': True}


if __name__ == '__main__':
    req = json.loads(Path(sys.argv[1]).read_text())
    result = run(req)
    Path(sys.argv[2]).write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
