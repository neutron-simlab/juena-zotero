#!/bin/bash
# Reload the add-on while the engine writes, N times; each time the fresh engine checks the file.
#   dev/reload-during-write.sh 3
cd "$(dirname "$0")/.."
TOKEN=$(cat .dev-token); H="X-Juena-Dev: $TOKEN"; B=http://127.0.0.1:23119/juena-dev
for run in $(seq 1 "${1:-3}"); do
  curl -s -H "$H" "$B/probe?name=lifecycle-write&seconds=30" >/dev/null; sleep 2
  before=$(curl -s -H "$H" $B/ping); curl -s -H "$H" $B/reload >/dev/null
  ok=""
  for i in $(seq 1 40); do
    sleep 0.5
    r=$(curl -s --max-time 3 -H "$H" $B/ping || echo "(no answer)")
    if [[ "$r" == *'"engine":true'* && "$r" != "$before" ]]; then ok="engine back after $(echo "$i*0.5" | bc) s"; break; fi
  done
  echo "run $run: ${ok:-NOT back; last: $r}"
  PROBE_TIMEOUT=30 dev/probe.sh lifecycle-check | grep -E "stoppedBy|integrity|rowsMatch|ERROR|TIMEOUT" | tr -s ' ' | tr '\n' ' '
  echo
done
