#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -s app/templates/fern-distribution.json ]]; then
    echo "Missing bundled fern distribution. Rebuild it from ESM2.csv with scripts/build_fern_distribution.py." >&2
    exit 1
fi
stage=$(mktemp -d "${TMPDIR:-/tmp}/permitkit-build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
source scripts/compiler.sh
bundle="$stage/PermitKit.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources" "$stage/PermitKit.iconset" dist
for arch in arm64 x86_64; do
    swiftc -O -whole-module-optimization -target "$arch-apple-macos14.0" "${swift_args[@]}" app/native/*.swift -o "$stage/PermitKit-$arch"
done
lipo -create "$stage/PermitKit-arm64" "$stage/PermitKit-x86_64" -output "$bundle/Contents/MacOS/PermitKit"
swift "${swift_args[@]}" scripts/icon.swift "$stage/PermitKit.iconset"
/usr/bin/python3 - "$stage/PermitKit.iconset" "$bundle/Contents/Resources/PermitKit.icns" <<'PYICON'
import pathlib, struct, sys
source=pathlib.Path(sys.argv[1])
chunks=[]
for code, name in [("icp4","16x16"),("icp5","32x32"),("ic07","128x128"),("ic08","256x256"),("ic09","512x512"),("ic10","512x512@2x"),("ic11","16x16@2x"),("ic12","32x32@2x"),("ic13","128x128@2x"),("ic14","256x256@2x")]:
    data=(source/("icon_"+name+".png")).read_bytes()
    chunks.append(struct.pack(">4sI",code.encode(),len(data)+8)+data)
body=b"".join(chunks)
pathlib.Path(sys.argv[2]).write_bytes(struct.pack(">4sI",b"icns",len(body)+8)+body)
PYICON
cp app/Info.plist "$bundle/Contents/Info.plist"
cp -XR app/ui app/templates "$bundle/Contents/Resources/"
park_zip="${PERMITKIT_PARK_DATA_ZIP:-dist/PermitKit-ParkData.zip}"
if [[ ! -s "$park_zip" ]]; then
    echo "Set PERMITKIT_PARK_DATA_ZIP to PermitKit-ParkData.zip from the release, or generate it with scripts/build_park_data.py." >&2
    exit 1
fi
python3 - "$park_zip" "$bundle/Contents/Resources/ParkData" <<'PYDATA'
from pathlib import Path, PurePosixPath
from shutil import copyfileobj
from zipfile import ZipFile
import sys

destination = Path(sys.argv[2])
with ZipFile(sys.argv[1]) as archive:
    for entry in archive.infolist():
        path = PurePosixPath(entry.filename)
        if not path.parts or path.parts[0] != "PermitKit-ParkData" or ".." in path.parts:
            raise SystemExit("Unexpected data archive path: " + entry.filename)
        if entry.is_dir():
            continue
        target = destination.joinpath(*path.parts[1:])
        target.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(entry) as source, target.open("xb") as out:
            copyfileobj(source, out)
if not (destination / "全国共通" / "parks_and_forests.gpkg").is_file():
    raise SystemExit("Missing national park GeoPackage")
PYDATA
identity="${PERMITKIT_SIGN_IDENTITY:-${PARKMIT_SIGN_IDENTITY:--}}"
timestamp=(--timestamp=none)
if [[ "$identity" != "-" ]]; then timestamp=(--timestamp); fi
codesign --force --options runtime "${timestamp[@]}" --entitlements app/entitlements.plist --sign "$identity" "$bundle"
codesign --verify --strict "$bundle"
notary_profile="${PERMITKIT_NOTARY_PROFILE:-${PARKMIT_NOTARY_PROFILE:-}}"
if [[ -n "$notary_profile" ]]; then
    [[ "$identity" != "-" ]] || { echo "Developer ID Application identity required for notarization." >&2; exit 1; }
    ditto -c -k --sequesterRsrc --keepParent "$bundle" "$stage/upload.zip"
    xcrun notarytool submit "$stage/upload.zip" --keychain-profile "$notary_profile" --wait
    xcrun stapler staple "$bundle"
    xcrun stapler validate "$bundle"
fi
if [[ -n "$notary_profile" ]]; then
    ditto -c -k --sequesterRsrc --keepParent "$bundle" "$stage/PermitKit-macOS.zip"
else
    ditto -c -k --norsrc --noextattr --noqtn --keepParent "$bundle" "$stage/PermitKit-macOS.zip"
fi
# Finish both transfers to the destination volume before publishing either file.
publish=$(mktemp -d dist/.permitkit-release.XXXXXXXX)
trap 'rm -rf "$stage" "$publish"' EXIT
mv "$stage/PermitKit-macOS.zip" "$publish/PermitKit-macOS.zip"
mv "$bundle" "$publish/PermitKit.app"
previous="$publish/previous.app"
if [[ -e dist/PermitKit.app ]]; then mv dist/PermitKit.app "$previous"; fi
if ! mv "$publish/PermitKit.app" dist/PermitKit.app; then
    if [[ -e "$previous" ]]; then mv "$previous" dist/PermitKit.app; fi
    exit 1
fi
if ! mv -f "$publish/PermitKit-macOS.zip" dist/PermitKit-macOS.zip; then
    mv dist/PermitKit.app "$publish/unpublished.app"
    if [[ -e "$previous" ]]; then mv "$previous" dist/PermitKit.app; fi
    exit 1
fi
