#!/bin/bash
# Usage: setup-wt.sh <worktree>. Links node_modules from main, with @agentix pointing at the worktree's own packages; copies untracked build outputs; builds spec schemas.
M=/Users/kelvx/Dev/projects/hackathons/agentix; W=$1; cd "$W" || exit 1; shopt -s nullglob dotglob
for d in node_modules app/node_modules host-old/node_modules packages/tradespace/node_modules packages/spec/node_modules packages/harness/node_modules packages/sandbox/node_modules packages/kernel/node_modules; do
  [ -d "$M/$d" ] || continue; mkdir -p "$d"
  for e in "$M/$d"/*; do n=$(basename "$e"); [ "$n" = "@agentix" ] && continue; [ -e "$d/$n" ] || ln -s "$e" "$d/$n"; done
  if [ -d "$M/$d/@agentix" ]; then mkdir -p "$d/@agentix"; for e in "$M/$d/@agentix"/*; do n=$(basename "$e"); [ -e "$d/@agentix/$n" ] || ln -s "$PWD/packages/$n" "$d/@agentix/$n"; done; fi
done
for p in packages/composer/dist packages/tradespace/src/strategy/reflex/cel_wasm/dist; do mkdir -p $p && cp -R $M/$p/. $p/; done
(cd packages/spec && bun build.ts >/dev/null 2>&1) && echo "spec built in $W"
