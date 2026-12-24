// Does Sarvam's streaming socket close by itself during silence? Streams N seconds of silence,
// then a recording, at real time, and prints when the socket closes. Never prints the key.
// Usage: node scripts/sarvam-idle-probe.mjs <seconds of silence> <audio file>
import "dotenv/config";
import { spawnSync } from "node:child_process";
import WebSocket from "ws";
const [silenceS = "25", file] = process.argv.slice(2);
const key = Object.entries(process.env).filter(([k]) => /^SARVAM_API_KEY/.test(k)).flatMap(([, v]) => v.split(",")).map((k) => k.trim()).find(Boolean);
const speech = file ? spawnSync("ffmpeg", ["-v", "error", "-i", file, "-t", "6", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1 << 26 }).stdout : Buffer.alloc(0);
const pcm = Buffer.concat([Buffer.alloc(Number(silenceS) * 32000), speech]);
const ws = new WebSocket("wss://api.sarvam.ai/speech-to-text-translate/ws?model=saaras:v3&input_audio_codec=pcm_raw&sample_rate=16000", { headers: { "Api-Subscription-Key": key } });
const t0 = Date.now(); const at = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
ws.on("open", async () => {
  console.log(at(), "open; silence", silenceS, "s then", (speech.length / 32000).toFixed(1), "s speech");
  for (let i = 0; i < pcm.length && ws.readyState === 1; i += 3200) {
    ws.send(JSON.stringify({ audio: { data: pcm.subarray(i, i + 3200).toString("base64"), sample_rate: 16000, encoding: "audio/wav" } }));
    await new Promise((r) => setTimeout(r, 100));
  }
  if (ws.readyState === 1) { ws.send(JSON.stringify({ type: "flush" })); setTimeout(() => ws.close(), 4000); }
});
ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); console.log(at(), m.type, JSON.stringify(m.data?.transcript ?? m.data ?? "").slice(0, 120)); });
ws.on("close", (code, reason) => console.log(at(), "CLOSED", code, reason.toString()));
ws.on("error", (e) => console.log(at(), "error", e.message));
