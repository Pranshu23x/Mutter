#!/usr/bin/env bash
# Lets the Mutter server (the mutter-api Worker) write dictations with Claude through the
# claude-max-api-proxy on this PC: cleanup and translation go to Claude, Groq takes over
# by itself whenever this PC, the tunnel or the proxy doesn't answer within 6 s.
# Speech-to-text stays with Sarvam (Claude doesn't take audio).
#
# Personal / testing use: a Max plan is for your own use, and dictations then depend on
# this PC being on. For real users, point CLAUDE_RELAY_URL at a server that uses an
# Anthropic API key instead (same OpenAI-style /v1/chat/completions call).
#
# Needs:
#   - the proxy listening on localhost:3456, started with API_KEYS=<the token in ~/mutter-claude-token.txt>
#     (the script creates the token the first time and tells you how to start the proxy)
#   - the proxy's Claude CLI started WITHOUT tools (see the check below)
#   - cloudflared (~/tools/cloudflared.exe or on PATH)
#   - wrangler logged in as the Cloudflare account that owns mutter-api
# Leave the window open; Ctrl+C stops the relay and switches the server back to Groq.
set -u
cd "$(dirname "$0")/.."
PORT=${CLAUDE_PROXY_PORT:-3456}
TOKEN_FILE=~/mutter-claude-token.txt
LOG="$(mktemp)"

[ -f "$TOKEN_FILE" ] || node -e "console.log('mutter-' + require('crypto').randomBytes(24).toString('hex'))" > "$TOKEN_FILE"
TOKEN=$(tr -d '\r\n' < "$TOKEN_FILE")

# 1. The proxy must not let Claude use tools. The stock proxy starts the Claude CLI with
#    --dangerously-skip-permissions (every tool on); dictations are text from app users, so
#    one could try to make Claude run commands on this PC. Turn tools off first: in
#    <proxy>/dist/subprocess/manager.js replace
#        "--dangerously-skip-permissions",
#    with
#        "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
#    and restart the proxy.
PROXY_DIR=${CLAUDE_PROXY_DIR:-"$(npm root -g 2>/dev/null)/claude-max-api-proxy"}
MANAGER="$PROXY_DIR/dist/subprocess/manager.js"
if [ ! -f "$MANAGER" ]; then
  echo "Can't find the proxy at $PROXY_DIR. Set CLAUDE_PROXY_DIR to the folder that has dist/subprocess/manager.js."; exit 1
fi
if grep -q -- "--dangerously-skip-permissions" "$MANAGER" || ! grep -q -- '"--tools"' "$MANAGER"; then
  echo "The proxy still lets Claude use tools ($MANAGER)."
  echo "Replace \"--dangerously-skip-permissions\", with \"--tools\", \"\", \"--strict-mcp-config\", \"--disable-slash-commands\", then restart it."
  exit 1
fi

# 2. The proxy must be running and must refuse callers without the token.
NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" -m 5 "http://127.0.0.1:$PORT/v1/models")
WITHAUTH=$(curl -s -o /dev/null -w "%{http_code}" -m 5 -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT/v1/models")
if [ "$WITHAUTH" != 200 ] || [ "$NOAUTH" != 401 ]; then
  echo "Start the proxy with this token first, e.g.:"
  echo "  API_KEYS=\$(cat $TOKEN_FILE) node \"$PROXY_DIR/dist/server/standalone.js\" $PORT"
  echo "(got $NOAUTH without the token and $WITHAUTH with it; need 401 and 200)"
  exit 1
fi

CLOUDFLARED=~/tools/cloudflared.exe
[ -x "$CLOUDFLARED" ] || CLOUDFLARED=$(command -v cloudflared || true)
[ -n "$CLOUDFLARED" ] || { echo "cloudflared not found (put it in ~/tools/cloudflared.exe or on PATH)."; exit 1; }

"$CLOUDFLARED" tunnel --no-autoupdate --protocol http2 --url "http://127.0.0.1:$PORT" > "$LOG" 2>&1 &
TUNNEL=$!
stop() {
  kill $TUNNEL 2>/dev/null
  echo y | npx wrangler secret delete CLAUDE_RELAY_URL --config wrangler.toml > /dev/null 2>&1
  echo "Relay stopped; the server is back on Groq."
}
trap stop EXIT

for i in $(seq 1 30); do
  URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOG" | head -1)
  [ -n "$URL" ] && break; sleep 1
done
[ -z "${URL:-}" ] && { echo "Tunnel didn't start:"; tail -5 "$LOG"; exit 1; }

printf %s "$TOKEN" | npx wrangler secret put CLAUDE_RELAY_TOKEN --config wrangler.toml > /dev/null 2>&1
printf %s "$URL" | npx wrangler secret put CLAUDE_RELAY_URL --config wrangler.toml > /dev/null 2>&1

for i in $(seq 1 20); do
  sleep 3
  S=$(curl -s -o /dev/null -w "%{http_code}" -m 15 -H "Authorization: Bearer $TOKEN" "$URL/v1/models")
  [ "$S" = 200 ] && { echo "Relay is up: dictations are now written by Claude (Groq if this PC doesn't answer). Keep this window open."; break; }
done
[ "${S:-}" = 200 ] || echo "Tunnel not reachable yet (HTTP ${S:-none}); dictations keep using Groq until it is."
wait $TUNNEL
