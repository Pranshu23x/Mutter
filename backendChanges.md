# Backend changes

Scope note: per the plan, backend changes were kept deliberately minimal — most of the
plumbing (word-usage tracking, plan limits, Supabase JWT verification) already existed
and just wasn't exposed or trusted correctly by the client. **No changes were made to
`routes/authRoutes.js` or `middleware/auth.js`** — Google sign-in is handled entirely by
the mobile app talking to Supabase directly (see the mobile-side plan), since
`middleware/auth.js`'s `authenticate` already validates any valid Supabase JWT
(`supabase.auth.getUser(token)`) regardless of whether it came from password login or
Google OAuth.

## 1. New route: `GET /api/usage/today` (`routes/usage.js`, mounted in `server.js`)

Added so the app can show today's word usage before the user ever speaks, instead of
only learning it as a side effect of a `/api/speech-to-text-translate` response.

- Auth-gated via the existing `authenticate` middleware.
- Reuses existing functions verbatim: `getTodayUsage` (`db/wordUsage.js`) and
  `getPlanLimits` (`config/plans.js`) — no new DB tables, no schema changes.
- Response shape: `{ usage, limit, plan, resetAt: "midnight UTC" }`.
- Mounted in `server.js` next to the other route groups: `app.use("/api/usage", arcjetProtection, usageRoutes)`.

## 2. `routes/payments.js` — webhook now requires real payment evidence before granting Pro

**Problem:** the `subscription.activated` webhook handler unconditionally set
`plan: "pro"` the moment the event arrived. `activated` fires once the payment
mandate/subscription is confirmed, which is not always the same instant as a captured
payment (e.g. in Razorpay test mode this can fire very fast relative to a human
completing checkout). This was the most likely source of "Pro" appearing to apply
before/without a real payment.

**Fix:**
- `subscription.activated`: still updates `status` as before, but now only flips
  `plan: "pro"` if the event carries real evidence of a charge — either
  `subEntity.paid_count >= 1` or an attached `event.payload.payment.entity.status === "captured"`.
- `subscription.charged` (the unambiguous real-charge event — carries a `payment_id`):
  previously only updated `status`, never touched `plan`. Now also sets `plan: "pro"`.
  This makes `charged` the primary trusted place Pro is granted, and fixes a latent bug
  where a renewal charge on a subscription that had somehow lost its `plan` value would
  never restore Pro.
- `subscription.resumed` is unchanged — it correctly re-grants Pro on an
  already-paid subscription, which is not a new payment event.

## 3. `routes/payments.js` `/create-subs` — abandoned subscriptions no longer block retries

**Problem:** the duplicate-subscription guard blocked creating a new subscription for
any existing row with status `created`, `authenticated`, or `active` — forever. If a
user started checkout and abandoned it (closed the payment page without paying), that
`created` row would permanently return "You already have a active subscription" on every
future upgrade attempt.

**Fix:** before the guard check, if the user's most recent subscription is `created` and
older than 30 minutes, it's now treated as abandoned: it's marked `cancelled` via the
existing `updateSubsStatus` helper, and the request proceeds to create a fresh
subscription instead of erroring.

## 4. API key rotation for Groq and Sarvam (`utils/apiKeyRotator.js`)

**Problem:** both `services/persona.js` (Groq) and `services/sarvam.js` (Sarvam) read a
single `*_API_KEY` env var once at module load and built one client from it — if that
key hit a rate limit or ran out of quota, every request failed until it reset.

**Fix:** new shared `KeyRotator` class loads *all* configured keys for a provider,
and `.run(fn)` calls `fn(apiKey)` with the current key; if the call throws a
rate-limit/quota-style error (HTTP 429, or a message matching "rate limit", "quota",
"insufficient credits", "limit exceeded", etc.), it marks that key on a 60s cooldown,
rotates to the next non-cooling-down key, and retries — up to once per configured key
— before giving up. Both `persona.js` and `sarvam.js` now build one client per key
(cached in a `Map`) and route their API calls through `groqKeys.run(...)` /
`sarvamKeys.run(...)` instead of a single module-level client.

**Required `.env` change — add your extra keys under one of these conventions**
(mix and match; all are merged and de-duplicated):
```
# numbered (keeps the existing GROQ_API_KEY / SARVAM_API_KEY as key #1)
GROQ_API_KEY=first-key
GROQ_API_KEY_2=second-key
GROQ_API_KEY_3=third-key
...
GROQ_API_KEY_10=tenth-key

SARVAM_API_KEY=first-key
SARVAM_API_KEY_2=second-key
...

# OR a single comma-separated var
GROQ_API_KEYS=key1,key2,key3,...
SARVAM_API_KEYS=key1,key2,key3,...
```
Right now `.env` only has the original single `GROQ_API_KEY` and `SARVAM_API_KEY` —
the rotator falls back to just those until more are added in one of the formats above.
Restart the server after editing `.env` (keys are loaded once at startup, per process).

**Note:** rotation state (which key is "current"/cooling down) is in-memory per Node
process — fine for a single server instance; if this ever runs multiple instances/PM2
cluster workers, each would rotate independently rather than sharing state.

## 5. Redesign branch (`redesign/yaps-ui-sqlite`, Dec 2026)

For the new phone app (on-phone SQLite history, retry any dictation, "Writes in" language).
**Not deployed yet** — the Worker must be deployed from the owner's Cloudflare account
(`npx wrangler deploy`) before the new app's language choice and older-history import work.

- **Output language** (`services/persona.js`): new `rewrite(transcript, { style, feel, outputLanguage })`
  runs the existing cleanup, then — only when a language other than English is picked —
  a translate step using OpenWhispr's translation prompt. 25 codes (`OUTPUT_LANGUAGES`);
  Hinglish is written in Roman letters only, Indian languages in their own script. If the
  model's reply is empty or runaway-long, the cleaned text is kept. Used by both
  `/api/speech-to-text-translate` (`output` form field) and the streaming socket
  (`output` query param); both return `outputLanguage`.
- **Cleanup prompt**: self-correction and spoken-punctuation rules taken from OpenWhispr
  ("no wait", "scratch that", "actually" only when it corrects; "period", "new line").
- **`language_code`** is now the output language (`en`, `hi`, `hinglish`, …) instead of the
  hard-coded `hi-IN`. The app maps old `xx-IN` rows to English.
- **`GET /api/translations`**: `?limit=` (default 50, max 500) and `?before=<ISO time>` so
  the app can page through every older dictation once and keep it on the phone.
- **`GET /api/translations/:id/audio`**: returns `{ url }`, a 10-minute signed link to that
  dictation's saved recording (bucket `audio-recordings`), or 404 when none was saved.
  Lets the app replay or retry a dictation it never had locally.
- Upload limit 10 MB → 25 MB (a 10-minute 16 kHz WAV is about 19 MB), so long dictations
  with pauses aren't rejected.

## 6. Claude for the rewrite (optional, `CLAUDE_RELAY_URL`, Dec 2026)

- **What**: with `CLAUDE_RELAY_URL` set, the cleanup and the translation (`services/persona.js`,
  `claudeComplete`) are written by Claude through an OpenAI-style `/v1/chat/completions`
  endpoint, e.g. the owner's claude-max-api-proxy reached through a tunnel. Speech-to-text
  stays with Sarvam (Claude does not take audio); both upload and live stream use it.
- **Fallback**: any error, empty reply or no answer within `CLAUDE_TIMEOUT_MS` (default
  6000) sends the same request to Groq, so a sleeping PC never fails a dictation.
- **Settings** (Worker secrets): `CLAUDE_RELAY_URL` (base URL, no `/v1`),
  `CLAUDE_RELAY_TOKEN` (sent as `Authorization: Bearer` and `X-Relay-Token`),
  optional `CLAUDE_MODEL` (default `claude-sonnet-4`, which the proxy maps to Sonnet).
- **Speed** (26 Dec, proxy on a PC): about 2.4 s per Claude call against about 0.4 s
  for Groq. English output is one call, other languages two (cleanup, then translate).
- **Start it**: `bash scripts/claude-relay.sh`. It opens a Cloudflare quick tunnel to the
  proxy and sets the two secrets on mutter-api; Ctrl+C removes the URL (back to Groq).
  It refuses to run unless the proxy needs a token and its Claude CLI has **tools off**.
  The stock proxy starts Claude with `--dangerously-skip-permissions`, and dictations are
  text from app users, so leaving tools on would let a dictation try to run commands on
  the PC. The script prints the one-line change that turns tools off.
- **Production**: a Max plan is for personal use. For real users, point
  `CLAUDE_RELAY_URL` at a server that uses an Anthropic API key; nothing else changes.
- **Tests**: `npm run test:server` covers Claude used, Claude failing, Claude too slow,
  and the phone's upload through Claude. A live check against a real proxy:
  `CLAUDE_LIVE_URL=http://127.0.0.1:3456 CLAUDE_LIVE_TOKEN=<key> npm run test:server`.
  On 26 Dec it turned "um so can you uh send me the report by thursday no wait friday
  and also cc rahul thanks" into "क्या आप मुझे शुक्रवार तक रिपोर्ट भेज सकते हैं, और Rahul
  को भी CC कर सकते हैं? धन्यवाद।".

## Non-code / external setup still required

- **Deploy the Worker** (section 5) from the owner's Cloudflare account:
  `npm ci`, `npm run test:server` (15 checks with Supabase/Sarvam/Groq faked, no keys needed;
  they include the phone's exact upload with `output=hi`),
  `npx wrangler login` as the account that owns `mutter-api`, then `npm run cf:deploy`.
  The bundle was checked with `wrangler deploy --dry-run` on 26 Dec (3 MB, builds clean).
  Until then the new app still works with the old server: history import gets the last
  50 dictations, and an older dictation's recording says the server needs an update.
- **CI keys for the phone build**: the fork's `Android build` workflow reads
  `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` from repository secrets
  (and `EXPO_PUBLIC_API_BASE_URL` from a variable, default the workers.dev URL). Without
  them the APK opens a "This build can't sign in" screen.

- **Supabase anon (public) key**: does not exist anywhere in this repo today (only the
  service-role `SUPABASE_SECRET_KEY` is used server-side). The mobile app needs the
  **anon** key (safe to embed client-side) to talk to Supabase directly for Google
  OAuth — get it from Supabase Dashboard → Project Settings → API, and put it in
  `mobile/.env` as `EXPO_PUBLIC_SUPABASE_ANON_KEY`. This is not a backend code change,
  just a value that needs to be sourced from the Dashboard.
- **Supabase Dashboard → Auth → URL Configuration**: add `mutter://**` to the Redirect
  URLs allowlist, so the OAuth callback is allowed to redirect back into the app.
- **Supabase Dashboard → Auth → Providers → Google**: enable it, with a Google Cloud
  Console OAuth Client (type **Web application** — Supabase's server performs the code
  exchange, not the phone), authorized redirect URI =
  `https://<project-ref>.supabase.co/auth/v1/callback`.
- **Razorpay Dashboard**: confirm the webhook secret (`RAZORPAY_WEBHOOK_SECRET`) and
  webhook URL are correctly configured for whichever environment is under test — the
  payment-verification fix above only helps if webhooks are actually reaching the
  server (a `localhost` backend during dev cannot receive real Razorpay webhooks at
  all).
