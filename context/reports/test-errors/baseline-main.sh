#!/bin/zsh
# Baseline (Worker 6): the files that failed in the final sweep, run on main's own code (the main checkout, read only),
# one at a time at 1-min load < 8, so a failure there predates fix/test-errors.
cd /Users/kelvx/Dev/projects/hackathons/agentix/host-old
R=/Users/kelvx/Dev/projects/hackathons/agentix-test-errors/context/reports/test-errors
L=$R/baseline-main.log
echo "main at $(git -C .. log --oneline -1)" > $L
for n in compare agents deployments permutations-core permutations-kills permutations-mission paper-limit revoke door findings; do
  while true; do l=$(sysctl -n vm.loadavg | awk '{print $2}'); awk "BEGIN{exit !($l < 8)}" && break; sleep 15; done
  echo "$(date +%H:%M:%S) start $n load $l" >> $L
  bun test tests/e2e/$n.test.ts > $R/bm-$n.log 2>&1
  echo "$(date +%H:%M:%S) done $n: $(grep -E '^ *[0-9]+ (pass|fail)' $R/bm-$n.log | tr '\n' ' ')" >> $L
done
echo "BASELINE DONE" >> $L
