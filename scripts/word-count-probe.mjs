// Checks the daily word counter end to end on the deployed mutter-api (BENCH_URL to override):
// a throwaway user dictates over the live stream, then over the upload route (the bubble's fallback),
// then twice at the same time; after each, GET /api/usage/today must equal the words reported so far.
// The user and its rows are deleted afterwards. Never prints keys or tokens.
// Usage: node scripts/word-count-probe.mjs [audio file]
import "dotenv/config";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import WebSocket from "ws";
import { createClient } from "@supabase/supabase-js";

const [file = "Test-audio/Recording.wav"] = process.argv.slice(2);
const BASE = process.env.BENCH_URL || "https://mutter-api.pranshukr006.workers.dev";
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const pcm = (start, dur) => spawnSync("ffmpeg", ["-v", "error", "-ss", String(start), "-t", String(dur), "-i", file, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1 << 26 }).stdout;

function wav(raw) {
    const h = Buffer.alloc(44);
    h.write("RIFF", 0); h.writeUInt32LE(36 + raw.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24);
    h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(raw.length, 40);
    return Buffer.concat([h, raw]);
}

function streamDictation(token, audio) {
    return new Promise((done) => {
        const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/api/speech-stream?persona=Personal`, { headers: { Authorization: `Bearer ${token}` } });
        let words = null;
        ws.on("open", async () => {
            for (let i = 0; i < audio.length && ws.readyState === 1; i += 3200) { ws.send(audio.subarray(i, i + 3200)); await new Promise((r) => setTimeout(r, 100)); }
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: "stop" }));
        });
        ws.on("message", (m) => { const j = JSON.parse(m.toString()); if (j.type === "result") words = j.wordsSpoken; else console.log("  stream:", j.type, j.message || ""); });
        ws.on("close", () => done(words));
        ws.on("error", (e) => { console.log("  stream error:", e.message); done(null); });
    });
}

async function uploadDictation(token, audio) {
    const form = new FormData();
    form.append("persona", "Personal");
    form.append("file", new Blob([wav(audio)], { type: "audio/wav" }), "dictation.wav");
    const res = await fetch(`${BASE}/api/speech-to-text-translate`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) console.log("  upload:", res.status, json.error || json.message || "");
    return json.wordsSpoken ?? null;
}

async function counter(token) {
    const res = await fetch(`${BASE}/api/usage/today`, { headers: { Authorization: `Bearer ${token}` } });
    return (await res.json()).usage;
}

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
    const token = login.session.access_token;
    await admin.from("subscription").insert({ user_id: userId, plan: "pro", status: "active" });

    let expected = 0;
    const check = async (label, words) => {
        expected += words.reduce((a, w) => a + (w ?? 0), 0);
        await new Promise((r) => setTimeout(r, 1500)); // the stream writes usage just after sending the result
        const got = await counter(token);
        console.log(`${got === expected ? "OK  " : "FAIL"} ${label}: words ${JSON.stringify(words)}, counter ${got}, expected ${expected}`);
    };
    await check("live stream", [await streamDictation(token, pcm(6, 6))]);
    await check("upload (bubble fallback)", [await uploadDictation(token, pcm(12, 6))]);
    await check("two at the same time", await Promise.all([streamDictation(token, pcm(6, 6)), streamDictation(token, pcm(12, 6))]));
} finally {
    if (userId) {
        const { data: files } = await admin.storage.from("audio-recordings").list(userId, { limit: 100 });
        if (files?.length) await admin.storage.from("audio-recordings").remove(files.map((f) => `${userId}/${f.name}`));
        for (const t of ["translations", "word_usage", "subscription"]) await admin.from(t).delete().eq("user_id", userId);
        await admin.auth.admin.deleteUser(userId);
    }
}
