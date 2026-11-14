#!/bin/sh
# Runs measure.ts once per size, each size in its own process, and appends each JSON line to the results file.
#
#   HOST_ROOT=<host-old tree> RUNS_DIR=<scratch folder> sh run.sh <results file> <size>...
#
# A <size> is MiB, or MiB:exact-bytes for a size that isn't a whole number of MiB. A process that dies without
# printing its line is recorded as process_failed, with its exit status, so no size goes missing silently.
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$1"
shift
for size in "$@"; do
  mib=${size%%:*}
  exact=
  case "$size" in
    *:*) exact=${size#*:} ;;
  esac
  if HOST_ROOT="$HOST_ROOT" RUNS_DIR="$RUNS_DIR" timeout 900 bun "$HERE/measure.ts" "$mib" $exact >> "$OUT" 2>> "$RUNS_DIR/stderr.txt"; then
    :
  else
    printf '{"mib": %s, "bytes_arg": "%s", "process_failed": %s}\n' "$mib" "$exact" "$?" >> "$OUT"
  fi
done
