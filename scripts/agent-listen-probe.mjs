// Checks the protocol the agent's /api/agent/listen relay speaks to Sarvam: the streaming
// speech-to-text-translate WebSocket with voice-activity signals, fed a recording in real time.
// Prints only what Sarvam sends back (speech start/end and text), never the key.
// Usage: node scripts/agent-listen-probe.mjs <audio file>   (needs ffmpeg)
import "dotenv/config";
import { spawnSync } from "node:child_process";
import WebSocket from "ws";

const file = process.argv[2];
const key = Object.entries(process.env).filter(([k]) => /^SARVAM_API_KEY/.test(k)).flatMap(([, v]) => v.split(",")).map((k) => k.trim()).find(Boolean);
if (!file || !key) { console.log("usage: node scripts/agent-listen-probe.mjs <audio>  (and a Sarvam key in the environment)"); process.exit(1); }

const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 }).stdout;
const url = "wss://api.sarvam.ai/speech-to-text-translate/ws?model=saaras:v3&input_audio_codec=pcm_raw&sample_rate=16000&vad_signals=true&high_vad_sensitivity=true";
const ws = new WebSocket(url, { headers: { "Api-Subscription-Key": key } });
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";

ws.on("open", async () => {
    console.log(at(), "open; streaming", (pcm.length / 32000).toFixed(1), "s of audio in real time");
    const chunk = 3200; // 100 ms
    for (let i = 0; i < pcm.length; i += chunk) {
        ws.send(JSON.stringify({ audio: { data: pcm.subarray(i, i + chunk).toString("base64"), sample_rate: 16000, encoding: "audio/wav" } }));
        await new Promise((r) => setTimeout(r, 100));
    }
    // Two seconds of silence, as a pause in a conversation, then close.
    const silence = Buffer.alloc(3200);
    for (let i = 0; i < 20; i++) { ws.send(JSON.stringify({ audio: { data: silence.toString("base64"), sample_rate: 16000, encoding: "audio/wav" } })); await new Promise((r) => setTimeout(r, 100)); }
    setTimeout(() => ws.close(), 3000);
});
ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === "events") console.log(at(), "speech", m.data?.signal_type);
    else if (m.type === "data") console.log(at(), "text:", JSON.stringify(m.data?.transcript));
    else console.log(at(), m.type, JSON.stringify(m.data || m).slice(0, 160));
});
ws.on("unexpected-response", (_req, res) => { console.log("HTTP", res.statusCode); process.exit(1); });
ws.on("error", (e) => console.log("error:", e.message));
ws.on("close", (code) => console.log(at(), "closed", code));
