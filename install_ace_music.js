const manifest = require('./install_components.json')
const parts = manifest.installs.ace_music.after.needs.map(id => manifest.components[id])
const gb = key => parts.reduce((n, c) => n + (c[key] || 0), 0) / 1e9
module.exports = {
  requires: { bundle: 'ai' },
  run: [
    { method: 'notify', params: {
      html: `<b>ACE Music V1 Flash</b><br>About ${gb('download_bytes').toFixed(2)} GB to download. Allow ${(Math.ceil((gb('disk_bytes') + gb('transient_bytes')) * 100) / 100).toFixed(2)} GB free. Accept the licence in Audio → Compose first.`
    } },
    { method: 'shell.run', params: { message: 'ltx-2-mlx/env/bin/python scripts/music_ace/install.py' } }
  ]
}
