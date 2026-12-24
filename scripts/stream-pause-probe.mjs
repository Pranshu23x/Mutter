// Reproduces "dictation stops if I pause": a throwaway Pro user streams speech, a long pause, then more speech
// to /api/speech-stream (BENCH_URL, default the deployed mutter-api) and prints every server event and the close.
// The user and its rows are deleted afterwards. Never prints keys or tokens.
// Usage: node scripts/stream-pause-probe.mjs <pause seconds> <audio file>
import "dotenv/config";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import WebSocket from "ws";
import { createClient } from "@supabase/supabase-js";
const [pauseS = "20", file = "Test-audio/Recording.wav"] = process.argv.slice(2);
const BASE = process.env.BENCH_URL || "https://mutter-api.pranshukr006.workers.dev";
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const pcm = (start, dur) => spawnSync("ffmpeg", ["-v", "error", "-ss", String(start), "-t", String(dur), "-i", file, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1 << 26 }).stdout;
const audio = Buffer.concat([pcm(6, 5), Buffer.alloc(Number(pauseS) * 32000), pcm(11, 5)]);
const PASSWORD = `Probe-${crypto.randomBytes(8).toString("hex")}`;
let userId = null;
try {
    const email = `mutter-probe-${Date.now()}@example.com`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
    const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
    const { data: login, error: e2 } = await anon.auth.signInWithPassword({ email, password: PASSWORD });
    if (e2) throw e2;
    await admin.from("subscription").insert({ user_id: userId, plan: "pro", status: "active" });
    await new Promise((done) => {
        const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/api/speech-stream?persona=Personal`, { headers: { Authorization: `Bearer ${login.session.access_token}` } });
        const t0 = Date.now(); const at = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
        // Like the phone (OkHttp pingInterval 20 s): a ping every 20 s, and report whether pongs come back.
        let pings = 0, pongs = 0;
        const pinger = setInterval(() => { if (ws.readyState === 1) { pings++; ws.ping(); } }, 20000);
        ws.on("pong", () => { pongs++; console.log(at(), `pong ${pongs}/${pings}`); });
        ws.on("close", () => { clearInterval(pinger); console.log(at(), `pings ${pings}, pongs ${pongs}`); });
        ws.on("open", async () => {
            console.log(at(), `open: 5 s speech, ${pauseS} s pause, 5 s speech`);
            for (let i = 0; i < audio.length && ws.readyState === 1; i += 3200) { ws.send(audio.subarray(i, i + 3200)); await new Promise((r) => setTimeout(r, 100)); }
            if (ws.readyState === 1) { console.log(at(), "stop"); ws.send(JSON.stringify({ type: "stop" })); }
        });
        ws.on("message", (m) => { const j = JSON.parse(m.toString()); console.log(at(), j.type, j.transcript ? JSON.stringify(j.transcript).slice(0, 200) : (j.message || "")); });
        ws.on("close", (code, r) => { console.log(at(), "CLOSED", code, r.toString()); done(); });
        ws.on("error", (e) => { console.log(at(), "error", e.message); done(); });
    });
} finally {
    if (userId) {
        const { data: files } = await admin.storage.from("audio-recordings").list(userId, { limit: 100 });
        if (files?.length) await admin.storage.from("audio-recordings").remove(files.map((f) => `${userId}/${f.name}`));
        for (const t of ["translations", "word_usage", "subscription"]) await admin.from(t).delete().eq("user_id", userId);
        await admin.auth.admin.deleteUser(userId);
    }
}
