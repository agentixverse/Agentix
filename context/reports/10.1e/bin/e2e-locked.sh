#!/bin/zsh
# Runs each named e2e file alone under the shared lane lock (Manager, 2026-11-24): one file per lock, load < 8.
LOCK=/Users/kelvx/Dev/projects/hackathons/agentix/context/workers/.e2e-lock
HOST=/Users/kelvx/Dev/projects/hackathons/agentix-10.1e/host-old
LOGS=/Users/kelvx/Dev/projects/hackathons/agentix-10.1e/context/reports/10.1e/logs
tag=${TAG:-e2e}
for f in "$@"; do
  while true; do
    load=$(sysctl -n vm.loadavg | awk '{print $2}')
    if [ "$(echo "$load < 8" | bc)" = 1 ] && mkdir "$LOCK" 2>/dev/null; then break; fi
    echo "$(date +%T) waiting ($f, load $load)"; sleep 60
  done
  echo "Worker 4 (10.1e, $f) $(date '+%F %T')" > "$LOCK/owner"
  echo "$(date +%T) run $f"
  (cd "$HOST" && timeout 1500 bun test "tests/e2e/$f.test.ts" > "$LOGS/$tag-$f.log" 2>&1)
  rm -rf "$LOCK"
  echo "$(date +%T) $f: $(grep -E '^ [0-9]+ (pass|fail)' "$LOGS/$tag-$f.log" | tr '\n' ' ')"
done
