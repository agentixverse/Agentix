#!/bin/zsh
# Final serial sweep (Worker 6): every e2e file, one at a time, each started only at 1-min load < 8.
cd /Users/kelvx/Dev/projects/hackathons/agentix-test-errors/host-old
R=../context/reports/test-errors
L=$R/sweep-final.log
: > $L
for f in tests/e2e/*.test.ts; do
  n=$(basename $f .test.ts)
  while true; do l=$(sysctl -n vm.loadavg | awk '{print $2}'); awk "BEGIN{exit !($l < 8)}" && break; sleep 15; done
  echo "$(date +%H:%M:%S) start $n load $l" >> $L
  bun test $f > $R/sf-$n.log 2>&1
  echo "$(date +%H:%M:%S) done $n: $(grep -E '^ *[0-9]+ (pass|fail)' $R/sf-$n.log | tr '\n' ' ')" >> $L
done
echo "SWEEP DONE" >> $L
