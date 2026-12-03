#!/bin/zsh
# Serial e2e lane after merging main cf2ba30: one file at a time, each started only at 1-min load < 8.
cd "${0:A:h}/../../../host-old"
R=../context/reports/test-errors
for f in errors paper composer-host door parity capabilities paper-limit revoke reflex findings limits compliance permutations-core permutations-kills permutations-mission; do
  while (( $(sysctl -n vm.loadavg | awk '{print int($2)}') >= 8 )); do sleep 20; done
  echo "$(date +%T) start $f load $(sysctl -n vm.loadavg)" >> $R/lane-r3.log
  bun test tests/e2e/$f.test.ts > $R/r3-$f.log 2>&1
  echo "$(date +%T) done $f: $(grep -E '^ *[0-9]+ (pass|fail)$' $R/r3-$f.log | tr '\n' ' ')" >> $R/lane-r3.log
done
echo "$(date +%T) LANE DONE" >> $R/lane-r3.log
