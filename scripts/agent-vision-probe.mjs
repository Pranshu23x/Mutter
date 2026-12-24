// Does a model (through the mutter-agent server) actually see the screenshot? Sends a solid-colour image and asks its colour.
//   node scripts/agent-vision-probe.mjs
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { deflateSync } from "node:zlib";

const SERVER = "https://mutter-agent.pranshukr006.workers.dev";
const opts = { auth: { persistSession: false } };
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opts);
const email = `mutter-visionprobe-${Date.now()}@example.com`, password = `Probe-${Math.random().toString(36).slice(2)}A1`;
const { data: made, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw error;
// A 64x64 solid green PNG.
const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const raw = Buffer.concat(Array.from({ length: 64 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3).map((_, i) => [0, 200, 0][i % 3])])));
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
try {
    const { data: login } = await createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opts).auth.signInWithPassword({ email, password });
    const auth = { Authorization: `Bearer ${login.session.access_token}`, "Content-Type": "application/json" };
    const { models } = await (await fetch(`${SERVER}/api/agent/config`, { headers: auth })).json();
    for (const m of models) {
        const t0 = Date.now();
        const res = await fetch(`${SERVER}/v1/chat/completions`, { method: "POST", headers: auth, body: JSON.stringify({ model: m.model, stream: false, ...m.extraBody,
            messages: [{ role: "user", content: [{ type: "text", text: "What single colour fills this image? One word." },
                { type: "image_url", image_url: { url: "data:image/png;base64," + png.toString("base64") } }] }] }) });
        const text = await res.text();
        let answer = text; try { answer = JSON.parse(text).choices[0].message.content; } catch {}
        console.log(m.model.padEnd(36), res.status, Date.now() - t0, "ms |", String(answer).replace(/\s+/g, " ").slice(0, 120));
    }
} finally { await admin.auth.admin.deleteUser(made.user.id); }
