#!/usr/bin/env bash
# Connects the Mutter Agent on the phone to the Claude proxy on this PC (local testing only).
# Starts the local model server with the relay token, opens a Cloudflare quick tunnel to it,
# and points the mutter-agent Worker at the tunnel. Leave this window open; Ctrl+C stops the relay
# (the phone then falls back to Groq on its own).
# Needs: the Claude proxy on localhost:3456, ~/tools/cloudflared.exe, ~/relay-token.txt.
set -u
cd "$(dirname "$0")/.."
LOG="$(mktemp)"
[ -f ~/relay-token.txt ] || node -e "console.log(require('crypto').randomBytes(24).toString('hex'))" > ~/relay-token.txt

if ! netstat -ano | grep -q ":4321 .*LISTENING"; then
  RELAY_TOKEN=$(tr -d '\r\n' < ~/relay-token.txt) CLAUDE_PROXY_URL=http://localhost:3456/v1 \
  CLAUDE_PROXY_KEY_FILE="$USERPROFILE/anthropic-key.txt" OPENROUTER_KEY_FILE="$USERPROFILE/openrouter-key.txt" \
    node scripts/agent-demo.mjs > /dev/null 2>&1 &
  SERVER=$!
fi

~/tools/cloudflared.exe tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:4321 > "$LOG" 2>&1 &
TUNNEL=$!
trap 'kill $TUNNEL ${SERVER:-} 2>/dev/null; echo "Relay stopped."' EXIT

for i in $(seq 1 30); do
  URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOG" | head -1)
  [ -n "$URL" ] && break; sleep 1
done
[ -z "$URL" ] && { echo "Tunnel didn't start:"; tail -5 "$LOG"; exit 1; }

printf %s "$URL" | npx wrangler secret put RELAY_URL --config agent/worker/wrangler.toml > /dev/null 2>&1
tr -d '\r\n' < ~/relay-token.txt | npx wrangler secret put RELAY_TOKEN --config agent/worker/wrangler.toml > /dev/null 2>&1

for i in $(seq 1 20); do
  sleep 3
  S=$(curl -s -m 15 https://mutter-agent.pranshukr006.workers.dev/api/agent/relay)
  case "$S" in *'"up"'*) echo "Relay is up. The phone's agent now uses Claude. Keep this window open."; break;; esac
done
case "$S" in *'"up"'*) ;; *) echo "Relay not reachable yet: $S";; esac
wait $TUNNEL
