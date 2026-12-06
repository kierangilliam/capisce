#!/usr/bin/env sh
set -eu

host=$(rustc -vV | awk '/^host:/ { print $2 }')

manifest_arg=""
if [ ! -f Cargo.toml ] && [ -f capiscehub/Cargo.toml ]; then
    manifest_arg="--manifest-path capiscehub/Cargo.toml"
fi

meta=$(cargo metadata $manifest_arg --format-version 1 --offline --filter-platform "$host" 2>/dev/null || cargo metadata $manifest_arg --format-version 1 --filter-platform "$host")

printf '%s' "$meta" | python3 -c '
import json, os, sys
meta = json.load(sys.stdin)
for pkg in meta["packages"]:
    if pkg["name"] == "laravel-rust" and pkg["id"] not in meta["workspace_members"]:
        print(os.path.join(os.path.dirname(pkg["manifest_path"]), "docs"))
        sys.exit(0)
sys.exit("laravel-rust package not found in cargo metadata")
'
