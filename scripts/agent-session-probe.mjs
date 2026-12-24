// Checks the agent's live listening session (/api/agent/listen) with a throwaway signed-in user: speaks a
// recording, stays quiet long enough for the server to let Sarvam's side go, speaks again, and confirms the
// phone's connection never closed and the agent token it was given signs in. Deletes the user after.
//   node scripts/agent-session-probe.mjs <audio file> [quiet seconds]   (needs ffmpeg, and .env as agent-cap-probe)
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";

const SERVER = "mutter-agent.pranshukr006.workers.dev";
const [file, quiet = "30"] = process.argv.slice(2);
const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 }).stdout;
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const email = `mutter-sessionprobe-${Date.now()}@example.com`, password = `Probe-${Math.random().toString(36).slice(2)}A1`;
const { data: made, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw error;
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
    const { data: login } = await createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
        .auth.signInWithPassword({ email, password });
    const ws = new WebSocket(`wss://${SERVER}/api/agent/listen?token=${encodeURIComponent(login.session.access_token)}`);
    let agentToken = null, closedAt = null;
    ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "ready") { agentToken = m.token; console.log(at(), "ready (agent token received)"); }
        else if (m.type !== "pong") console.log(at(), m.type, m.state || JSON.stringify(m.text || m.message || ""));
    });
    ws.on("close", (code) => { closedAt = at(); console.log(at(), "CLOSED", code); });
    await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
    const speak = async () => { for (let i = 0; i < pcm.length; i += 3200) { ws.send(pcm.subarray(i, i + 3200)); await sleep(100); } ws.send("flush"); };
    console.log(at(), "speaking"); await speak();
    console.log(at(), `quiet for ${quiet} s (pings only)`);
    for (let s = 0; s < Number(quiet); s += 10) { await sleep(10_000); ws.send("ping"); }
    console.log(at(), "speaking again"); await speak();
    await sleep(6000);
    console.log("connection stayed open:", closedAt === null);
    const cfg = await fetch(`https://${SERVER}/api/agent/tts`, { method: "POST", headers: { Authorization: `Bearer ${agentToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ text: "ok" }) });
    console.log("agent token signs in:", cfg.status === 200, cfg.status);
    ws.close();
} finally {
    await admin.auth.admin.deleteUser(made.user.id);
}
