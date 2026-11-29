#!/bin/bash
# Run one engine probe in the running Zotero and print its log and result.
#   dev/probe.sh db             dev/probe.sh concurrency "&toolMs=40"
set -e
cd "$(dirname "$0")/.."
TOKEN=$(cat .dev-token); H="X-Juena-Dev: $TOKEN"; B=http://127.0.0.1:23119/juena-dev
name=$1; extra=$2
curl -s --max-time 10 -H "$H" "$B/probe?name=$name$extra"; echo
while :; do s=$(curl -s --max-time 10 -H "$H" $B/status); case "$s" in *'"busy":false'*) break;; esac; sleep 1; done
echo "$s" | python3 -c '
import json,sys
s=json.loads(sys.stdin.read(), strict=False); name=sys.argv[1]
if s.get("error"): print("ERROR:", s["error"][:3000])
log=s["log"]; starts=[i for i,l in enumerate(log) if l.endswith("— "+name)]
print("\n".join(log[starts[-1] if starts else 0:]))
print(json.dumps(s["results"].get(name), indent=1))' "$name"
