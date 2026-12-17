#!/bin/bash
# 从 build/icon.png 生成 build/icon.icns (macOS 图标)
set -e
cd "$(dirname "$0")/.."
ICONSET=build/icon.iconset
mkdir -p "$ICONSET"
sips -z 16 16     build/icon.png --out "$ICONSET/icon_16x16.png"      >/dev/null
sips -z 32 32     build/icon.png --out "$ICONSET/icon_16x16@2x.png"   >/dev/null
sips -z 32 32     build/icon.png --out "$ICONSET/icon_32x32.png"      >/dev/null
sips -z 64 64     build/icon.png --out "$ICONSET/icon_32x32@2x.png"   >/dev/null
sips -z 128 128   build/icon.png --out "$ICONSET/icon_128x128.png"    >/dev/null
sips -z 256 256   build/icon.png --out "$ICONSET/icon_128x128@2x.png" >/dev/null
sips -z 256 256   build/icon.png --out "$ICONSET/icon_256x256.png"    >/dev/null
sips -z 512 512   build/icon.png --out "$ICONSET/icon_256x256@2x.png" >/dev/null
sips -z 512 512   build/icon.png --out "$ICONSET/icon_512x512.png"    >/dev/null
cp build/icon.png "$ICONSET/icon_512x512@2x.png"
iconutil -c icns "$ICONSET" -o build/icon.icns
rm -rf "$ICONSET"
echo "OK: build/icon.icns"
