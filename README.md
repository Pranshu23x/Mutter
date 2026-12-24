# Mutter Agent

**Say it in your language. Your Android phone does it.**

An open-source voice agent for Android. It listens, reads the screen, taps through your apps and talks back, in English, Hindi, Bengali, Tamil, Hinglish and other Indian languages.

[Try the open beta](https://lnkd.in/dHVbNuAA) · [License: AGPL-3.0](LICENSE)

## Speak your language

No need to switch to English. Talk the way you normally do, Hinglish included.

- **Command your phone** with the agent: just say what you want done.
- **Dictate anywhere** with Mutter: talk in Hindi, Bengali, Tamil, Hinglish or another Indian language and get clean English text.

## See it work

| “Turn on dark mode” | “Play Fireflies” |
|:---:|:---:|
| <img src="media/dark-mode.gif" width="320" alt="Mutter Agent turning on dark mode"> | <img src="media/play-music.gif" width="320" alt="Mutter Agent playing a song on YouTube"> |
| **“Set an alarm for 5 AM tomorrow”** | **“Find a car route and start navigation”** |
| <img src="media/set-alarm.gif" width="320" alt="Mutter Agent setting an alarm"> | <img src="media/navigate.gif" width="320" alt="Mutter Agent starting navigation in Google Maps"> |

<sub>Clips are sped up and edited for length.</sub>

## Why

Someone who is blind, or who can't easily use their hands, shouldn't have to hunt through a screen to set an alarm. They should be able to just ask.

It's early: it makes mistakes, setup takes some work, and it hasn't been tested with blind or elderly users yet. If you can help with that, please open an issue.

## How it works

```mermaid
flowchart LR
    V([Your voice]) --> STT[Speech to text<br>Sarvam Saaras v3]
    STT --> A[Agent loop<br>on the phone]
    S([Screen]) --> A
    A <--> M[Language model]
    A --> T[Taps, types, swipes]
    A --> TTS[Text to speech<br>Sarvam Bulbul v3]
```

| Part | What it uses |
|---|---|
| **Agent** | An Android accessibility service reads the screen and performs taps. The loop is ported from [Stardive](https://github.com/DanielOu1208/stardive). |
| **Models** | DeepSeek V4.1 Flash through OpenRouter, with Gemini Flash-Lite (optional) and Qwen on Groq as fallbacks. |
| **STT** (speech to text) | Sarvam `saaras:v3`, streamed live, translating Indian languages to English. |
| **TTS** (text to speech) | Sarvam `bulbul:v3`, falling back to Android's built-in voice. |
| **Safety** | Actions that send, post, pay, call or delete get a 3-second countdown you can cancel. |

### Voice typing (Mutter)

The repo also holds **Mutter**, everyday speech to text:

```mermaid
flowchart LR
    V([Speak in your language]) --> STT[Sarvam Saaras v3<br>to English]
    STT --> C[Groq model<br>cleans it up]
    C --> T([Text where you're typing])
```

## Privacy

Your voice, screen text and screenshots are sent to cloud services to run a task, and the agent server logs each step. Don't use it on screens you wouldn't want to share. If you run your own server, those logs are yours.

## Repository

| Folder | Contents |
|---|---|
| `agent-android/` | The Android agent (Kotlin) |
| `agent/` | Agent server (Cloudflare Worker) |
| `mobile/` | Mutter dictation app (React Native, Expo) |
| `server.js`, `worker.js`, `services/` | Dictation backend |
| `scripts/` | Tests and benchmarks |

## Run your own

You need Node.js, the Android SDK, a Cloudflare account, a Supabase project (sign-in), and API keys for Sarvam, OpenRouter and Groq.

**1. Agent server.** Create a D1 database, put its ID in `agent/worker/wrangler.toml`, then:

```bash
npx wrangler d1 execute mutter-agent-logs --remote --file agent/worker/schema.sql
npx wrangler deploy --config agent/worker/wrangler.toml
```

Add these with `npx wrangler secret put <NAME> --config agent/worker/wrangler.toml`: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SARVAM_API_KEYS`, `OPENROUTER_API_KEY`, `GROQ_API_KEYS`, and optionally `GEMINI_API_KEY`.

**2. Android app.** Point the default server URL in `Store.kt` to your Worker, then:

```bash
cd agent-android
./gradlew assembleDebug
```

Sign-in comes from the Mutter app, so both apps must be signed with the same key.

## License

[AGPL-3.0-or-later](LICENSE). If you distribute a modified version or run it as a service, you must share your source. Parts ported from Stardive remain under [Apache-2.0](LICENSES/Apache-2.0.txt); see [NOTICE](NOTICE).
