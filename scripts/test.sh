#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PARKMIT_TEST_DATA="${PARKMIT_TEST_DATA:-$PWD}"
if [[ ! -f "$PARKMIT_TEST_DATA/全国共通/parks_and_forests.gpkg" ]]; then
    echo 'Set PARKMIT_TEST_DATA to the national parks dataset directory for the integration tests.' >&2
    exit 1
fi
source scripts/compiler.sh
if ! command -v soffice >/dev/null; then
    echo "Headless LibreOffice (soffice) is required to test PDF output without opening Word." >&2
    exit 1
fi
test_root=$(mktemp -d "${TMPDIR:-/tmp}/parkmit-qa.XXXXXXXX")
bundle="$test_root/PermitKitQA.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources" "$test_root/library"
swiftc -D PARKMIT_QA -target "$(uname -m)-apple-macos14.0" "${swift_args[@]}" app/native/*.swift -o "$bundle/Contents/MacOS/PermitKit"
cp app/Info.plist "$bundle/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier jp.parkmit.qa' "$bundle/Contents/Info.plist"
cp -R app/ui app/templates "$bundle/Contents/Resources/"
ln -s "$(cd "$PARKMIT_TEST_DATA" && pwd -P)" "$bundle/Contents/Resources/ParkData"
export PARKMIT_TEST_HOME="$test_root/library" PARKMIT_TEST_SCRIPT="$PWD/tests/workflow.js"
export PARKMIT_TEST_LIVE_GSI=0
export PARKMIT_TEST_SOFFICE="$(command -v soffice)"
echo "$test_root"
"$bundle/Contents/MacOS/PermitKit"

# Simulate the short-term cache of a Mac that has visited this area before departure.
# Both launches use a disabled network. Only the permanent offline copy survives the restart.
python3 tests/offline_maps.py seed "$PARKMIT_TEST_HOME/TerrainTiles"
for phase in prepare restart; do
    if [[ "$phase" == restart ]]; then
        mv "$PARKMIT_TEST_HOME/TerrainTiles" "$test_root/removed-transient-cache"
    fi
    export PARKMIT_TEST_SCRIPT="$test_root/offline-$phase.js"
    printf "const offlinePhase = '%s'\n" "$phase" > "$PARKMIT_TEST_SCRIPT"
    cat tests/offline-workflow.js >> "$PARKMIT_TEST_SCRIPT"
    "$bundle/Contents/MacOS/PermitKit"
done
python3 tests/offline_maps.py verify "$PARKMIT_TEST_HOME"
python3 tests/mcp_workflow.py "$bundle/Contents/MacOS/PermitKit"

