#!/bin/bash
# Rebuild the dev add-on and reload it in the running Zotero (dev install: Zotero loads build/addon).
#   dev/reload.sh            from frontend/apps/zotero
set -e
cd "$(dirname "$0")/.."
node build.mjs --dev >/dev/null
TOKEN=$(cat .dev-token)
before=$(curl -s --max-time 5 -H "X-Juena-Dev: $TOKEN" http://127.0.0.1:23119/juena-dev/ping || true)
curl -s --max-time 5 -H "X-Juena-Dev: $TOKEN" http://127.0.0.1:23119/juena-dev/reload >/dev/null || { echo "Zotero did not answer; is it running with the dev install?"; exit 1; }
for i in $(seq 1 60); do
  sleep 0.5
  now=$(curl -s --max-time 3 -H "X-Juena-Dev: $TOKEN" http://127.0.0.1:23119/juena-dev/ping || true)
  case "$now" in *'"engine":true'*) [ "$now" != "$before" ] && { echo "reloaded: $now"; exit 0; };; *'"error":"'*) echo "engine failed: $now"; exit 1;; esac
done
echo "no engine after reload; last answer: $now"; exit 1
