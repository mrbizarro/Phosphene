#!/bin/bash
# Build scripts/bin/vision_seg from scripts/vision_seg.swift. Run it after every change to the source:
# a Mac without Apple's developer tools cannot build it by itself, so the finished program is part of the Studio.
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp vision_seg.swift "$tmp/"
( cd "$tmp" && swiftc -O -gnone -suppress-warnings -target arm64-apple-macosx14.0 -file-prefix-map "$tmp"=. vision_seg.swift -o vision_seg \
  && strip -x vision_seg 2>/dev/null && codesign --force --sign - --identifier phosphene.vision-seg vision_seg )
mkdir -p bin
mv -f "$tmp/vision_seg" bin/vision_seg
chmod 755 bin/vision_seg
printf '{\n "source_sha256": "%s",\n "sha256": "%s",\n "macos": "14.0"\n}\n' \
  "$(shasum -a 256 vision_seg.swift | cut -d' ' -f1)" "$(shasum -a 256 bin/vision_seg | cut -d' ' -f1)" > bin/vision_seg.json
echo "built scripts/bin/vision_seg"
