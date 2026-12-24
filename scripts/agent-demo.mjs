// Local investor demo: an on-screen iPhone that the agent drives by itself.
// Standalone (does not touch the deployed backend). Same agent loop as agent-sim.mjs,
// streamed to the browser step by step.
// Run: node scripts/agent-demo.mjs  ->  http://localhost:4321
//      DEMO_PHONE=x86sim node scripts/agent-demo.mjs   (the real iOS Simulator in WSL)
import "dotenv/config";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { userText } from "../agent/prompt.js";
import { agentStep } from "../agent/step.js";
import { formatAction } from "../agent/actions.js";
import { FakeIPhone } from "../agent/fakeIPhone.js";
import { X86SimPhone } from "../agent/x86simPhone.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = process.env.DEMO_PORT || 4321;
process.env.AGENT_GROQ_BASE_URL ??= "https://mutter-groq-relay.pranshukr006.workers.dev"; // Groq blocks some campus egress IPs
process.env.AGENT_MODEL ??= "openai/gpt-oss-120b"; // bigger model for the demo: steadier multi-step plans
const page = new URL("./agent-demo.html", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (o) => ({ ...o, elements: o.elements.map(({ onTap, ...e }) => e) });

const REAL = process.env.DEMO_PHONE === "x86sim";
const SHOT = join(tmpdir(), "mutter-iphone.png");
// WSL sees C:\\... as /mnt/c/...
const SHOT_WSL = SHOT.replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).replace(/\\/g, "/");
let cancelRisky = false;
let busy = false;

async function run(instruction, emit) {
    const phone = REAL ? new X86SimPhone() : new FakeIPhone();
    const history = [];
    emit("screen", { screen: strip(await phone.observe()) });
    for (let turn = 1; turn <= 8; turn++) {
        const screen = await phone.observe();
        emit("thinking", {});
        const { actions } = await agentStep({ instruction, history, observation: strip(screen) });
        if (!actions.length) return emit("done", { summary: "No actions from the model." });
        const before = `${phone.app}/${phone.thread}`;
        for (const [i, action] of actions.entries()) {
            if (action.type === "done") return emit("done", { summary: action.summary, sent: phone.sent, spoken: phone.spoken });
            const el = action.type === "tap" ? screen.elements.find((e) => e.index === action.index) : null;
            if (action.risk) {
                // RiskGate: a 3s window to stop anything that sends, posts, pays or deletes.
                cancelRisky = false;
                emit("countdown", { risk: action.risk, step: formatAction(action), target: el?.label });
                for (let s = 0; s < 30 && !cancelRisky; s++) await sleep(100);
                if (cancelRisky) return emit("done", { summary: `Stopped by you before: ${action.risk}` });
            }
            emit("action", { step: formatAction(action), target: el?.label, frame: el?.frame, type: action.type, text: action.text });
            await sleep(650); // let the tap animation land before the screen changes
            const { outcome, target } = await phone.run(action, screen);
            history.push({ action, target, outcome });
            emit("screen", { screen: REAL ? { real: true, app: phone.app, elements: [] } : strip(phone.observe()), sent: phone.sent, outcome });
            await sleep(350);
            // Real phone: anything that can change the screen gets a fresh look before the next step.
            const changed = REAL ? !["type", "say", "wait", "confirm"].includes(action.type) : `${phone.app}/${phone.thread}` !== before;
            if (changed && i < actions.length - 1) break;
        }
    }
    emit("done", { summary: "Stopped after 8 turns." });
}

http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(await readFile(page));
    }
    if (url.pathname === "/mode") return res.end(JSON.stringify({ real: REAL }));
    // Same contract as the backend's POST /api/agent/step, minus auth: for the Android agent
    // app on the emulator (which reaches this PC's localhost as 10.0.2.2). Local only.
    // Same as the mutter-agent Worker's endpoint, minus login: the phone's Stardive loop streams from here.
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
        // Reached from the internet through the relay tunnel: only the agent Worker, which holds RELAY_TOKEN, may call it.
        if (process.env.RELAY_TOKEN && req.headers["x-relay-token"] !== process.env.RELAY_TOKEN) {
            res.writeHead(401, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: { message: "Unauthorized" } }));
        }
        let body = "";
        for await (const chunk of req) body += chunk;
        const keys = Object.entries(process.env).filter(([k]) => /^GROQ_API_KEY/.test(k)).flatMap(([, v]) => v.split(",")).map((k) => k.trim()).filter(Boolean);
        const base = process.env.AGENT_GROQ_BASE_URL ? `${process.env.AGENT_GROQ_BASE_URL.replace(/\/$/, "")}/openai/v1` : "https://api.groq.com/openai/v1";
        let upstream;
        // Stardive's OpenRouter models go to OpenRouter (key read from OPENROUTER_KEY_FILE, never printed).
        const requested = JSON.parse(body).model || "";
        // Local testing only: Claude through a proxy on this PC (CLAUDE_PROXY_URL, key read from CLAUDE_PROXY_KEY_FILE, never printed).
        if (/^claude-/.test(requested) && process.env.CLAUDE_PROXY_URL) {
            const { readFileSync } = await import("node:fs");
            const proxyKey = readFileSync(process.env.CLAUDE_PROXY_KEY_FILE, "utf8").trim();
            // The proxy drops the system message: fold it into the user message as a text block.
            const req = JSON.parse(body);
            const sys = (req.messages || []).filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
            req.messages = (req.messages || []).filter((m) => m.role !== "system").map((m, i) => {
                if (i !== 0 || m.role !== "user" || !sys) return m;
                const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
                return { ...m, content: [{ type: "text", text: sys + "\n\n---\n\n" + parts.filter((p) => p.type === "text").map((p) => p.text).join("\n") }, ...parts.filter((p) => p.type !== "text")] };
            });
            upstream = await fetch(`${process.env.CLAUDE_PROXY_URL}/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${proxyKey}`, "Content-Type": "application/json" }, body: JSON.stringify(req) }).catch((e) => ({ ok: false, status: 502, text: async () => JSON.stringify({ error: { message: e.message } }), headers: new Headers() }));
        } else if (/^gemini-/.test(requested) && process.env.GEMINI_KEY_FILE) {
            // Google's Gemini through its OpenAI-compatible endpoint (key read from GEMINI_KEY_FILE, never printed).
            const { readFileSync } = await import("node:fs");
            const gKey = readFileSync(process.env.GEMINI_KEY_FILE, "utf8").trim();
            upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${gKey}`, "Content-Type": "application/json" }, body }).catch((e) => ({ ok: false, status: 502, text: async () => JSON.stringify({ error: { message: e.message } }), headers: new Headers() }));
        } else if (/^(deepseek\/|openai\/gpt-6)/.test(requested)) {
            const { readFileSync } = await import("node:fs");
            const orKey = readFileSync(process.env.OPENROUTER_KEY_FILE, "utf8").trim();
            upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${orKey}`, "Content-Type": "application/json" }, body }).catch((e) => ({ ok: false, status: 502, text: async () => JSON.stringify({ error: { message: e.message } }), headers: new Headers() }));
        }
        // Round-robin over the keys: each has its own 8k tokens/minute, and one screenshot costs ~2k.
        const start = (globalThis.keyTurn = ((globalThis.keyTurn ?? -1) + 1) % keys.length);
        // Every key rate limited: Groq's per-minute window refills in seconds, so wait that out once
        // rather than pushing the phone onto its text-only fallback for a whole minute.
        // One pass over the keys, no waiting: on a rate limit the phone moves straight to its next model.
        for (let round = 0; round < 1 && !upstream; round++) {
            for (const key of [...keys.slice(start), ...keys.slice(0, start)]) {
                upstream = await fetch(`${base}/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body }).catch((e) => ({ ok: false, status: 502, text: async () => JSON.stringify({ error: { message: e.message } }), headers: new Headers() }));
                if (upstream.status !== 429) break;
            }
            if (upstream.status !== 429) break;
            const wait = Math.min(Number(upstream.headers.get("retry-after")) || 4, 10); // per-minute windows refill in seconds
            await new Promise((r) => setTimeout(r, wait * 1000));
        }
        const parsed = JSON.parse(body);
        const userMsg = parsed.messages?.find((m) => m.role === "user");
        const userText = typeof userMsg?.content === "string" ? userMsg.content : (userMsg?.content || []).find((p) => p.type === "text")?.text || "";
        if (!upstream.ok) {
            const text = await upstream.text();
            console.log(`[stardive] ${parsed.model} HTTP ${upstream.status}: ${text.slice(0, 160)}`);
            res.writeHead(upstream.status, { "Content-Type": "application/json" });
            return res.end(text);
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        let reply = "", pending = "", usage = null;
        for await (const chunk of upstream.body) {
            res.write(chunk);
            pending += Buffer.from(chunk).toString();
            const lines = pending.split("\n");
            pending = lines.pop();
            for (const line of lines) if (line.startsWith("data: {")) try { const j = JSON.parse(line.slice(6)); reply += j.choices?.[0]?.delta?.content || ""; usage = j.x_groq?.usage || j.usage || usage; } catch {}
        }
        res.end();
        if (process.env.AGENT_LOG_PROMPTS) console.log(userText.replace(/^/gm, "    "));
        console.log(`[stardive] ${usage ? `[${usage.prompt_tokens}+${usage.completion_tokens} tok] ` : ""}${parsed.model}${Array.isArray(userMsg?.content) ? " +screenshot" : ""} ${(userText.match(/, app ([^,\n]+)/) || [])[1] || ""}: ${reply.trim().replace(/\s+/g, " ").slice(0, 200)}`);
        return;
    }
    // The phone reads its model chain here (same shape as the Worker's /api/agent/config).
    if (url.pathname === "/api/agent/config") {
        // A fast model drives every step; Claude (through the CLI proxy, ~4 s a call) only checks the result once.
        const claude = process.env.CLAUDE_PROXY_URL ? { model: process.env.CLAUDE_MODEL || "claude-sonnet-5", screenshot: true, timeout: 30, extraBody: { max_tokens: 300 } } : null;
        // Same chain the phone gets from the mutter-agent Worker when the relay is on: Claude first, Groq as fallback.
        const models = [
            { model: "deepseek/deepseek-v4.1-flash-1214", screenshot: true, timeout: 8, extraBody: { max_tokens: 2000, provider: { order: ["modal/fast", "fireworks/ultrafast", "particle-ai/us/fast"], allow_fallbacks: false } } },
            ...(process.env.GEMINI_KEY_FILE ? [{ model: "gemini-3.5-flash-lite", screenshot: true, timeout: 12, extraBody: { max_tokens: 400, reasoning_effort: "none" } }] : []),
            ...(claude ? [{ ...claude, timeout: 40, extraBody: { max_tokens: 400 } }] : []),
            { model: "qwen/qwen3.8-27b", screenshot: true, timeout: 10, extraBody: { max_tokens: 400, reasoning_effort: "none" } },
        ];
        res.writeHead(200, { "Content-Type": "application/json" });
        // Claude through the CLI proxy is accurate but ~4 s a call: skip the extra "is it done?" call for it.
        return res.end(JSON.stringify({ latestVersion: 0, maxModelCalls: 20, maxActions: 40, models }));
    }
    // Same as the Worker's voice endpoint (Sarvam Bulbul), minus login, so the phone's voice can be tested here.
    if (url.pathname === "/api/agent/tts" && req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const { text = "" } = JSON.parse(body || "{}");
        const key = Object.entries(process.env).filter(([k]) => /^SARVAM_API_KEY/.test(k)).flatMap(([, v]) => v.split(","))[0]?.trim();
        const r = await fetch("https://api.sarvam.ai/text-to-speech", { method: "POST", headers: { "api-subscription-key": key, "Content-Type": "application/json" },
            body: JSON.stringify({ text: text.slice(0, 500), target_language_code: "en-IN", speaker: "priya", model: "bulbul:v3", pace: 1.05 }) }).catch(() => null);
        const data = r?.ok ? await r.json() : null;
        console.log(`[voice] "${text.slice(0, 60)}" -> ${data ? "sarvam audio" : "failed " + (r?.status ?? "network")}`);
        res.writeHead(data ? 200 : 502, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(data ? { audio: data.audios[0] } : { error: "voice failed" }));
    }
    if (url.pathname === "/api/agent/step" && req.method === "POST") {
        try {
            let body = "";
            for await (const chunk of req) { body += chunk; if (body.length > 2e6) throw new Error("too large"); }
            const { instruction, history = [], observation, conversation = "" } = JSON.parse(body);
            if (typeof instruction !== "string" || !Array.isArray(observation?.elements)) throw new Error("instruction and observation.elements are required");
            const { actions, raw } = await agentStep({ instruction, history, observation, conversation });
            console.log(`[android] ${observation.app} ${observation.elements.length} els -> ${raw.trim().replace(/\s+/g, " ").slice(0, 160)}`);
            if (process.env.AGENT_LOG_ELEMENTS) console.log(userText({ instruction, history, observation }).replace(/^/gm, "    "));
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ actions }));
        } catch (err) {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: err.message }));
        }
    }
    if (url.pathname === "/shot.png" && REAL) {
        try { await new X86SimPhone().screenshot(SHOT_WSL); res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" }); return res.end(await readFile(SHOT)); }
        catch { res.writeHead(503); return res.end(); }
    }
    if (url.pathname === "/cancel") { cancelRisky = true; return res.end("ok"); }
    if (url.pathname === "/run") {
        const task = (url.searchParams.get("task") || "").slice(0, 300).trim();
        if (!task) { res.writeHead(400); return res.end("task required"); }
        if (busy) { res.writeHead(409); return res.end("already running"); }
        busy = true;
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        try { await run(task, emit); }
        catch (err) { emit("failure", { message: err.message || "Agent failed" }); }
        finally { busy = false; res.end(); }
        return;
    }
    res.writeHead(404); res.end();
}).listen(PORT, "127.0.0.1", () => {
    console.log(`Agent demo: http://localhost:${PORT}`);
    // The first model call opens the connection to Groq (~16 s on this network); pay that now, not in the demo.
    const t0 = Date.now();
    agentStep({ instruction: "warm up", observation: { width: 1, height: 1, elements: [] } })
        .then(() => console.log(`model warm in ${Date.now() - t0} ms`), (e) => console.log(`warm-up failed: ${e.message}`));
});
