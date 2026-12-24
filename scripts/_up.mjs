import "dotenv/config";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
const BASE = "https://mutter-api.pranshukr006.workers.dev";
const opt = { auth: { persistSession: false } };
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opt), anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opt);
const email = `mutter-probe-${Date.now()}@example.com`, password = `P-${crypto.randomBytes(9).toString("hex")}`;
const id = (await admin.auth.admin.createUser({ email, password, email_confirm: true })).data.user.id;
try {
    const jwt = (await anon.auth.signInWithPassword({ email, password })).data.session.access_token;
    for (const s of [5, 26]) {
        const wav = spawnSync("ffmpeg", ["-v", "error", "-stream_loop", "-1", "-i", "Test-audio/Recording.wav", "-t", String(s), "-ac", "1", "-ar", "16000", "-f", "wav", "-"], { maxBuffer: 1 << 26 }).stdout;
        const f = new FormData(); f.append("persona", "Work"); f.append("file", new Blob([wav], { type: "audio/wav" }), "a.wav");
        const t = Date.now(); const r = await fetch(BASE + "/api/speech-to-text-translate", { method: "POST", headers: { Authorization: `Bearer ${jwt}` }, body: f });
        const j = await r.json().catch(() => ({}));
        console.log(`${s}s -> ${r.status} in ${Date.now() - t} ms, words ${(j.transcript || "").split(/\s+/).filter(Boolean).length} ${j.error || ""}`);
    }
    await new Promise((r) => setTimeout(r, 4000));
} finally {
    const { data: files } = await admin.storage.from("audio-recordings").list(id);
    if (files?.length) await admin.storage.from("audio-recordings").remove(files.map((f) => `${id}/${f.name}`));
    for (const t of ["translations", "subscription", "word_usage"]) await admin.from(t).delete().eq("user_id", id);
    console.log("cleanup:", (await admin.auth.admin.deleteUser(id)).error?.message || "done");
}
