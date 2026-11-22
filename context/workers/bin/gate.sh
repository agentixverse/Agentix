#!/usr/bin/env bash
# The manager's full host suite, one file at a time. Usage: gate.sh <worktree> <outfile>
cd "$1/host-old" || exit 1
: > "$2"
shopt -s globstar nullglob; for f in tests/**/*.test.ts; do
  out=$(timeout 600 bun test "$f" 2>&1 | tail -40)
  sum=$(echo "$out" | grep -E '^ *[0-9]+ (pass|fail)' | tr '\n' ' ')
  echo "$f: $sum" >> "$2"
  if echo "$out" | grep -qE '^ *[1-9][0-9]* fail'; then echo "$out" | grep -E '\(fail\)|error:' | head -15 >> "$2"; fi
done
echo DONE >> "$2"
