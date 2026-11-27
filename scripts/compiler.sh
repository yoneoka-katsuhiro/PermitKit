#!/bin/bash
# Older Command Line Tools upgrades can leave two identical SwiftBridging module maps.
# Overlay the stale duplicate only for this compiler invocation.
cache="${PARKMIT_MODULE_CACHE:-${TMPDIR:-/tmp}/parkmit-swift-cache}"
mkdir -p "$cache"
swift_args=(-module-cache-path "$cache")
inc="$(dirname "$(/usr/bin/xcrun -f swiftc)")/../include/swift"
if [[ -f "$inc/bridging.modulemap" && -f "$inc/module.modulemap" ]] && diff -I '^//.*[0-9][0-9][0-9][0-9]' "$inc/bridging.modulemap" "$inc/module.modulemap" >/dev/null; then
    printf '%s\n' '// SwiftBridging is present in bridging.modulemap.' > "$cache/empty.modulemap"
    /usr/bin/python3 - "$inc/module.modulemap" "$cache" <<'PY'
import json, pathlib, sys
p=pathlib.Path(sys.argv[2]).resolve()
(p/"overlay.json").write_text(json.dumps({"version":0,"use-external-names":False,"roots":[{"type":"file","name":str(pathlib.Path(sys.argv[1]).resolve()),"external-contents":str(p/"empty.modulemap")}]}))
PY
    swift_args+=(-vfsoverlay "$cache/overlay.json" -Xcc -ivfsoverlay -Xcc "$cache/overlay.json")
fi

