// mutter-agent: the agent's server, separate from production mutter-api.
//   POST /v1/chat/completions (Bearer <Mutter login token>) -> the model's streamed reply. The phone runs
//                          Stardive's loop and builds its own prompt, as Stardive does; this endpoint only
//                          holds the model keys, checks the login, and logs each request and reply.
//   GET  /api/agent/config -> model list, limits and the latest app version
//   POST /api/agent/step   (Bearer <Mutter login token>)  -> { actions }  (older app versions)
//   everything else        -> static files in ./public (download page + mutter-agent.apk)
// Secrets (set with `wrangler secret put`): GROQ_API_KEYS, SUPABASE_URL, SUPABASE_SECRET_KEY.
import { agentStep } from "../step.js";

const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// A verified token is trusted for a few minutes, so each step doesn't pay a Supabase round trip.
const verified = new Map(); // token -> { until: expiry ms, userId }
const TRUST_MS = 5 * 60_000;

// A Mutter login token lasts an hour, but the agent's live session runs until the user stops it. So once a
// login checks out, the phone also gets an agent token of its own: "mt1.<user>.<expiry ms>.<signature>",
// signed with the server's Supabase key, good for 30 days.
const AGENT_TOKEN_DAYS = 30;

async function sign(text, env) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SUPABASE_SECRET_KEY),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
    return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function agentToken(userId, env) {
    const body = `mt1.${userId}.${Date.now() + AGENT_TOKEN_DAYS * 86_400_000}`;
    return `${body}.${await sign(body, env)}`;
}

/** The signed-in user's id, or null. Takes a Mutter login token or an agent token. */
async function signedIn(token, env) {
    if (!token) return null;
    if (token.startsWith("mt1.")) {
        const [, userId, until, mac] = token.split(".");
        const ok = Number(until) > Date.now() && mac === await sign(`mt1.${userId}.${until}`, env);
        return ok ? userId : null;
    }
    const known = verified.get(token);
    if (known && known.until > Date.now()) return known.userId;
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const userId = (await res.json().catch(() => ({}))).id || "unknown";
    if (verified.size > 1000) verified.clear();
    verified.set(token, { until: Date.now() + TRUST_MS, userId });
    return userId;
}

/**
 * The agent's natural voice: Sarvam's Bulbul text-to-speech, for signed-in users. Returns { audio: <base64 WAV> };
 * the phone falls back to Android's own voice on any error. Keys: SARVAM_API_KEYS (comma-separated) secret.
 */
async function speech(request, env) {
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    let userId = null;
    try { userId = await signedIn(token, env); } catch { return json({ error: "login check failed" }, 503); }
    if (!userId) return json({ error: "Sign in to Mutter first" }, 401);
    const keys = String(env.SARVAM_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
    if (!keys.length) return json({ error: "no voice key" }, 503);
    const { text } = await request.json().catch(() => ({}));
    if (typeof text !== "string" || !text.trim()) return json({ error: "text required" }, 400);
    const body = JSON.stringify({
        text: text.slice(0, 500), target_language_code: env.AGENT_VOICE_LANGUAGE || "en-IN",
        speaker: env.AGENT_VOICE || "priya", model: "bulbul:v3", pace: 1.05,
    });
    const first = Math.floor(Math.random() * keys.length);
    for (let i = 0; i < keys.length; i++) {
        const res = await fetch("https://api.sarvam.ai/text-to-speech", {
            method: "POST", headers: { "api-subscription-key": keys[(first + i) % keys.length], "Content-Type": "application/json" }, body,
        });
        if (res.status === 429 || res.status === 402 || res.status === 403) continue;
        if (!res.ok) return json({ error: `voice HTTP ${res.status}` }, 502);
        const data = await res.json();
        return json({ audio: (data.audios || [])[0] || "" });
    }
    return json({ error: "voice quota used up" }, 503);
}

/**
 * The agent's ears, like Stardive's always-on microphone: the phone streams raw 16 kHz PCM over this
 * WebSocket for as long as the conversation is open, and Sarvam's streaming speech-to-text (with voice
 * activity signals) sends back when speech starts and ends and the text of each stretch of speech,
 * translated to English. The phone turns those into partial transcripts and finished utterances.
 * To the phone: {"type":"speech","state":"start"|"end"} · {"type":"text","text":"…"} · {"type":"error","message":"…"}
 */
async function listen(request, env) {
    if (request.headers.get("Upgrade") !== "websocket") return json({ error: "WebSocket only" }, 426);
    const url = new URL(request.url);
    let userId = null;
    try { userId = await signedIn(url.searchParams.get("token") || "", env); } catch { /* treated as signed out */ }
    if (!userId) return json({ error: "Sign in to Mutter first" }, 401);
    const keys = String(env.SARVAM_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
    if (!keys.length) return json({ error: "No speech key" }, 503);

    // The phone's connection stays open for the whole session. Behind it, the connection to Sarvam opens when
    // audio arrives and is reopened whenever Sarvam ends it (it closes idle streams), so the phone never sees a
    // break. Audio that arrives while Sarvam's side is (re)opening is held and sent once it is ready.
    const [client, phone] = Object.values(new WebSocketPair());
    phone.accept();
    const tell = (msg) => { try { phone.send(JSON.stringify(msg)); } catch { /* phone gone */ } };
    let upstream = null;   // the open Sarvam socket
    let opening = null;    // a Sarvam socket being opened
    let held = [];         // audio waiting for it
    let closed = false;
    let idle = null;

    const audioMessage = (bytes) => JSON.stringify({ audio: { data: Buffer.from(bytes).toString("base64"), sample_rate: 16000, encoding: "audio/wav" } });
    const dropUpstream = (ws) => {
        if (upstream === ws) upstream = null;
        try { ws.close(1000, "done"); } catch { /* already closed */ }
    };
    const openUpstream = () => {
        if (upstream || opening || closed) return;
        opening = fetch("https://api.sarvam.ai/speech-to-text-translate/ws?model=saaras:v3&input_audio_codec=pcm_raw" +
            "&sample_rate=16000&vad_signals=true&high_vad_sensitivity=true", {
            headers: { Upgrade: "websocket", "Api-Subscription-Key": keys[Math.floor(Math.random() * keys.length)] },
        }).then((res) => {
            const ws = res.webSocket;
            if (!ws) throw new Error(`Sarvam answered ${res.status}`);
            ws.accept();
            ws.addEventListener("message", (e) => {
                let m; try { m = JSON.parse(e.data); } catch { return; }
                if (m.type === "events" && m.data?.signal_type) tell({ type: "speech", state: m.data.signal_type === "START_SPEECH" ? "start" : "end" });
                else if (m.type === "data" && m.data?.transcript) tell({ type: "text", text: m.data.transcript });
                else if (m.type === "error") { console.error("[listen] sarvam:", m.data?.error); dropUpstream(ws); }
            });
            ws.addEventListener("close", () => { if (upstream === ws) upstream = null; });
            ws.addEventListener("error", () => { if (upstream === ws) upstream = null; });
            if (closed) { dropUpstream(ws); return; }
            upstream = ws;
            for (const chunk of held) ws.send(chunk);
            held = [];
        }).catch((e) => {
            console.error("[listen] couldn't reach Sarvam:", e.message);
            held = []; // retried with the next audio
        }).finally(() => { opening = null; });
    };

    phone.addEventListener("message", (e) => {
        if (typeof e.data === "string") {
            if (e.data === "ping") tell({ type: "pong" });
            else if (e.data === "flush" && upstream) { try { upstream.send(JSON.stringify({ type: "flush" })); } catch { upstream = null; } }
            return;
        }
        const msg = audioMessage(e.data);
        // Sarvam's side is let go after 20 s without audio (the phone sends none while the room is quiet).
        clearTimeout(idle);
        idle = setTimeout(() => upstream && dropUpstream(upstream), 20_000);
        if (upstream) { try { upstream.send(msg); return; } catch { upstream = null; } }
        if (held.length < 100) held.push(msg); // up to 10 s
        openUpstream();
    });
    const end = () => {
        closed = true;
        clearTimeout(idle);
        if (upstream) dropUpstream(upstream);
        try { phone.close(1000, "closed"); } catch { /* already closed */ }
    };
    phone.addEventListener("close", end);
    phone.addEventListener("error", end);
    // The phone keeps this token for its session (and the tasks it runs), so the hour-long login can lapse.
    tell({ type: "ready", token: await agentToken(userId, env) });
    return new Response(null, { status: 101, webSocket: client });
}

/** The model chain the phone builds (Stardive's presets): first the primary, then fallbacks. Override with AGENT_MODELS (JSON). */
const MODELS = (env) => {
    if (env.AGENT_MODELS) { try { return JSON.parse(env.AGENT_MODELS); } catch { /* fall through */ } }
    // With a relay to the owner's Claude (RELAY_URL), Claude drives every step and Groq is the fallback
    // when the relay is down.
    // OpenRouter's DeepSeek drives; Claude through the relay (when set) is the first backup, then Groq.
    // DeepSeek drives (Stardive's model); Google's free Gemini Flash-Lite is the first backup when its key is set,
    // then Claude through the relay (when set), then Groq.
    const [deepseek, ...groq] = STARDIVE_MODELS;
    const gemini = env.GEMINI_API_KEY ? [GEMINI_FLASH_LITE] : [];
    const claude = env.RELAY_URL ? [RELAY_CLAUDE(env)] : [];
    return [deepseek, ...gemini, ...claude, ...groq];
};

/** Gemini 3.5 Flash-Lite on Google's free tier, through Gemini's OpenAI-compatible endpoint. Sees screenshots. */
const GEMINI_FLASH_LITE = { model: "gemini-3.5-flash-lite", upstream: "gemini", screenshot: true, timeout: 12,
    extraBody: { max_tokens: 400, reasoning_effort: "none", stream_options: { include_usage: true } } };
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

/** Claude through the relay (a tunnel to the Claude proxy on the owner's PC). */
const RELAY_CLAUDE = (env) => ({ model: env.RELAY_MODEL || "claude-sonnet-5", upstream: "relay", screenshot: true, timeout: 40, extraBody: { max_tokens: 400 } });

/**
 * Stardive's own presets (Core/ActionModels/Presets.swift, SessionController.makeModel): DeepSeek V4.1 Flash on
 * the providers' fast tiers, then GPT-6.1 Terra on OpenAI's priority tier, both through OpenRouter. Groq's Qwen
 * stays as a last resort. `upstream` says where this server sends the model's requests.
 */
const STARDIVE_MODELS = [
    { model: "deepseek/deepseek-v4.1-flash-1214", name: "deepseek-v4.1-flash", upstream: "openrouter", screenshot: true, timeout: 5,
      // Reasoning capped at 250 tokens: unlimited, it cost 0.2-3 s before each first action (and emptied replies
      // that ran out of time); off, it fumbled more (scripts/agent-precision-eval.mjs: ~22/32 off, ~29/32 capped).
      extraBody: { max_tokens: 2000, usage: { include: true }, reasoning: { max_tokens: 250 }, provider: { order: ["modal/fast", "fireworks/ultrafast", "particle-ai/us/fast"], allow_fallbacks: false } } },
    { model: "qwen/qwen3.8-27b", upstream: "groq", screenshot: true, timeout: 10, extraBody: { max_tokens: 400, reasoning_effort: "none", stream_options: { include_usage: true } } },
];

const GROQ = "https://api.groq.com/openai/v1/chat/completions";
const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
const ALLOWED = ["model", "messages", "stream", "max_tokens", "max_completion_tokens", "temperature", "reasoning_effort", "reasoning_format", "stream_options", "top_p", "usage", "provider", "reasoning"];

/**
 * OpenAI-compatible chat completions for the phone's ChatCompletionsActionModel: checks the Mutter login,
 * allows only the configured models, rotates Groq keys on 429, streams the reply straight back, and logs
 * the request (without the screenshot) and the assembled reply to D1.
 */
/**
 * Beta cap: at most AGENT_TASKS_PER_IP_PER_DAY tasks a day from one IP address. A task is many model calls with
 * the same X-Task-Id, so only a new task id counts. The IP is stored as a hash, not the address itself.
 */
const countedTasks = new Set(); // task ids this isolate already let through: later model calls of a task skip D1
async function overDailyCap(request, env) {
    const taskId = (request.headers.get("X-Task-Id") || "").slice(0, 64);
    if (!env.LOGS || !taskId || countedTasks.has(taskId)) return false;
    if (countedTasks.size > 5000) countedTasks.clear();
    const day = new Date().toISOString().slice(0, 10);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}:${request.headers.get("CF-Connecting-IP") || ""}`));
    const ip = [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
    const added = await env.LOGS.prepare("INSERT OR IGNORE INTO ip_tasks (ip, day, task_id) VALUES (?, ?, ?)").bind(ip, day, taskId).run();
    if (!added.meta.changes) { countedTasks.add(taskId); return false; } // this task was already counted
    const { n } = await env.LOGS.prepare("SELECT COUNT(*) AS n FROM ip_tasks WHERE ip = ? AND day = ?").bind(ip, day).first();
    if (n <= Number(env.AGENT_TASKS_PER_IP_PER_DAY || 40)) { countedTasks.add(taskId); return false; }
    await env.LOGS.prepare("DELETE FROM ip_tasks WHERE ip = ? AND day = ? AND task_id = ?").bind(ip, day, taskId).run();
    return true;
}

async function chatCompletions(request, env, ctx) {
    if (request.method !== "POST") return json({ error: { message: "POST only" } }, 405);
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return json({ error: { message: "Agent server not set up" } }, 503);
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    // The login is checked first (instant for the agent's own mt1 tokens and cached logins), so nobody unsigned
    // reaches a model. The daily cap (D1 writes) is checked while the model request is already on its way; a
    // request over the cap is cancelled before any of its reply is sent.
    let userId = null;
    try { userId = await signedIn(token, env); } catch { return json({ error: { message: "Couldn't check your Mutter login, try again" } }, 503); }
    if (!userId) return json({ error: { message: "Sign in to Mutter first" } }, 401);
    const capped = overDailyCap(request, env).catch(() => false);
    const upstream = new AbortController();
    const allowed = async () => {
        if (!(await capped)) return { userId };
        upstream.abort();
        return { refused: json({ error: { message: `Daily limit reached: ${env.AGENT_TASKS_PER_IP_PER_DAY || 40} tasks a day during the beta. Try again tomorrow.` } }, 429) };
    };

    const text = await request.text();
    if (text.length > 4_000_000) return json({ error: { message: "Too large" } }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: { message: "Bad JSON" } }, 400); }
    const preset = MODELS(env).find((m) => m.model === body.model);
    if (!preset) return json({ error: { message: `Model not allowed: ${body.model}` } }, 400);
    const forward = Object.fromEntries(Object.entries(body).filter(([k]) => ALLOWED.includes(k)));
    if (preset.upstream === "relay") {
        const started = Date.now();
        const sent = fetch(`${env.RELAY_URL.replace(/\/$/, "")}/v1/chat/completions`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Relay-Token": env.RELAY_TOKEN || "" }, body: JSON.stringify(forward), signal: upstream.signal,
        }).catch((e) => new Response(JSON.stringify({ error: { message: `Relay unreachable: ${e.message}` } }), { status: 502 }));
        const { refused } = await allowed();
        if (refused) return refused;
        const res = await sent;
        return relay(res, env, ctx, { userId, taskId: (request.headers.get("X-Task-Id") || "").slice(0, 64) || null, body: forward, started });
    }
    if (preset.upstream === "gemini") {
        if (!env.GEMINI_API_KEY) return json({ error: { message: "Agent server has no Gemini key" } }, 503);
        const started = Date.now();
        const sent = fetch(GEMINI, { method: "POST", headers: { Authorization: `Bearer ${env.GEMINI_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(forward), signal: upstream.signal }).catch((e) => e);
        const { refused } = await allowed();
        if (refused) return refused;
        const res = await sent;
        if (res instanceof Error) return json({ error: { message: `Gemini unreachable: ${res.message}` } }, 502);
        return relay(res, env, ctx, { userId, taskId: (request.headers.get("X-Task-Id") || "").slice(0, 64) || null, body: forward, started });
    }
    if (preset.upstream === "openrouter") {
        if (!env.OPENROUTER_API_KEY) return json({ error: { message: "Agent server has no OpenRouter key" } }, 503);
        const started = Date.now();
        const sent = fetch(OPENROUTER, { method: "POST", headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json", "X-Title": "Mutter Agent" }, body: JSON.stringify(forward), signal: upstream.signal }).catch((e) => e);
        const { refused } = await allowed();
        if (refused) return refused;
        const res = await sent;
        if (res instanceof Error) return json({ error: { message: `OpenRouter unreachable: ${res.message}` } }, 502);
        return relay(res, env, ctx, { userId, taskId: (request.headers.get("X-Task-Id") || "").slice(0, 64) || null, body: forward, started });
    }

    const { refused } = await allowed();
    if (refused) return refused;
    const keys = String(env.GROQ_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
    if (!keys.length) return json({ error: { message: "Agent server has no model keys" } }, 503);
    const started = Date.now();
    let res;
    // Start at a random key so load spreads; on a rate limit try the next one. If every key is limited,
    // Groq's per-minute window refills in seconds: wait that out once rather than sending the phone to its
    // text-only fallback model for a whole minute.
    const first = Math.floor(Math.random() * keys.length);
    for (let round = 0; round < 1; round++) { // one pass over the keys: a limited phone falls back to its next model at once
        for (let i = 0; i < keys.length; i++) {
            res = await fetch(GROQ, { method: "POST", headers: { Authorization: `Bearer ${keys[(first + i) % keys.length]}`, "Content-Type": "application/json" }, body: JSON.stringify(forward) });
            if (res.status !== 429) break;
        }
        if (res.status !== 429) break;
        const wait = Math.min(Number(res.headers.get("retry-after")) || 4, 10); // per-minute windows refill in seconds
        await new Promise((r) => setTimeout(r, wait * 1000));
    }
    return relay(res, env, ctx, { userId, taskId: (request.headers.get("X-Task-Id") || "").slice(0, 64) || null, body: forward, started });
}

/** Streams the upstream reply back to the phone and logs it; passes errors (with Retry-After) through. */
async function relay(res, env, ctx, row) {
    if (!res.ok || !res.body) {
        const errorText = await res.text();
        logChat(env, ctx, { ...row, error: `HTTP ${res.status}: ${errorText.slice(0, 500)}` });
        const headers = { "Content-Type": res.headers.get("Content-Type") || "application/json" };
        if (res.headers.get("Retry-After")) headers["Retry-After"] = res.headers.get("Retry-After");
        return new Response(errorText, { status: res.status, headers });
    }
    const [toPhone, toLog] = res.body.tee();
    ctx.waitUntil(readReply(toLog).then((reply) => logChat(env, ctx, { ...row, reply })));
    return new Response(toPhone, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
}

/** The answer text of a streamed reply, assembled from its SSE chunks. */
async function readReply(stream) {
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", reply = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
            try { reply += JSON.parse(line.slice(5)).choices?.[0]?.delta?.content || ""; } catch { /* not JSON */ }
        }
    }
    return reply;
}

/** One D1 row per model call: the user message (instruction, steps, screen) without the screenshot, and the reply. */
function logChat(env, ctx, row) {
    if (!env.LOGS) return;
    const user = (row.body.messages || []).find((m) => m.role === "user");
    const userText = typeof user?.content === "string" ? user.content : (user?.content || []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
    const instruction = (userText.match(/^Instruction[^:]*: (.*)$/m) || [])[1] || "";
    const app = (userText.match(/, app ([^,\n]+)/) || [])[1] || null;
    const image = Array.isArray(user?.content) && user.content.some((p) => p.type === "image_url");
    ctx.waitUntil(env.LOGS.prepare(
        "INSERT INTO steps (user_id, task_id, instruction, conversation, history, app, screen, reply, actions, error, ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(row.userId, row.taskId, instruction, `${row.body.model}${image ? " +screenshot" : ""}`, null, app, userText.slice(0, 12000),
        row.reply ?? null, null, row.error ?? null, Date.now() - row.started)
        .run().catch((e) => console.error("[agent] log failed:", e.message)));
}

/** One row per step in D1, written after the reply so logging never slows the phone. */
function logStep(env, ctx, row) {
    if (!env.LOGS) return;
    const screen = (row.observation?.elements || []).map((e) => `${e.index} ${e.kind} ${e.label || e.identifier || ""}`).join("\n").slice(0, 6000);
    ctx.waitUntil(env.LOGS.prepare(
        "INSERT INTO steps (user_id, task_id, instruction, conversation, history, app, screen, reply, actions, error, ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(row.userId, row.taskId || null, row.instruction, row.conversation || null, JSON.stringify(row.history || []).slice(0, 20000),
        row.observation?.app || null, screen, row.raw || null, row.actions ? JSON.stringify(row.actions) : null, row.error || null, row.ms)
        .run().catch((e) => console.error("[agent] log failed:", e.message)));
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        // Read by the phone at the start of each task: tuning lives here, so changing it needs no app update.
        if (url.pathname === "/api/agent/config") {
            return json({
                latestVersion: Number(env.AGENT_APP_VERSION || 0),
                apkUrl: `${url.origin}/mutter-agent.apk`,
                maxModelCalls: Number(env.AGENT_MAX_MODEL_CALLS || 12),
                maxActions: Number(env.AGENT_MAX_ACTIONS || 25),
                models: MODELS(env),
            });
        }
        if (url.pathname === "/v1/chat/completions") return chatCompletions(request, env, ctx);
        if (url.pathname === "/api/agent/listen") return listen(request, env);
        // Whether the OpenRouter key works and how much credit is left (never the key itself).
        if (url.pathname === "/api/agent/openrouter") {
            const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY || ""}` } }).catch(() => null);
            const d = r && r.ok ? (await r.json()).data : null;
            return json({ valid: !!d, remaining: d?.limit_remaining ?? null, usage: d?.usage ?? null, freeTier: d?.is_free_tier ?? null });
        }
        // Whether the relay to the owner's PC is reachable (status only, nothing else).
        if (url.pathname === "/api/agent/relay") {
            if (!env.RELAY_URL) return json({ relay: "off" });
            const started = Date.now();
            const r = await fetch(`${env.RELAY_URL.replace(/\/$/, "")}/mode`).catch(() => null);
            const detail = r && !r.ok ? ((await r.text()).match(/error code: \d+|Error \d{4}[^<]*/) || [""])[0] : undefined;
            return json({ relay: r && r.ok ? "up" : "down", status: r ? r.status : 0, detail, ms: Date.now() - started });
        }
        if (url.pathname === "/api/agent/tts") return speech(request, env);
        if (url.pathname !== "/api/agent/step") return env.ASSETS.fetch(request);
        if (request.method !== "POST") return json({ error: "POST only" }, 405);

        if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
            return json({ error: "Agent server not set up: SUPABASE_URL and SUPABASE_SECRET_KEY secrets are missing" }, 503);
        }
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        let userId = null;
        try { userId = await signedIn(token, env); } catch (error) {
            console.error("[agent] login check failed:", error.message);
            return json({ error: "Couldn't check your Mutter login, try again" }, 503);
        }
        if (!userId) return json({ error: "Sign in to Mutter first" }, 401);

        const text = await request.text();
        if (text.length > 1_000_000) return json({ error: "Too large" }, 413);
        let body;
        try { body = JSON.parse(text); } catch { return json({ error: "Bad JSON" }, 400); }
        const { instruction, unfinished, history = [], observation, conversation = "", taskId } = body || {};
        if (typeof instruction !== "string" || !instruction.trim() || !Array.isArray(observation?.elements)) {
            return json({ error: "instruction and observation.elements are required" }, 400);
        }
        if (observation.elements.length > 400 || history.length > 100) return json({ error: "Screen or history too large" }, 413);

        const started = Date.now();
        const row = { userId, taskId: typeof taskId === "string" ? taskId.slice(0, 64) : null, instruction, conversation, history, observation };
        try {
            const { actions, raw } = await agentStep({
                instruction: instruction.slice(0, 2000), unfinished: !!unfinished, history, observation,
                conversation: typeof conversation === "string" ? conversation : "",
            });
            logStep(env, ctx, { ...row, raw, actions, ms: Date.now() - started });
            return json({ actions });
        } catch (error) {
            console.error("[agent] step failed:", error.message);
            logStep(env, ctx, { ...row, error: error.message, ms: Date.now() - started });
            return json({ error: "Agent model unavailable" }, 502);
        }
    },
};
