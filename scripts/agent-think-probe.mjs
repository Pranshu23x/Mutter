// Measures how long DeepSeek (through the mutter-agent server) spends reasoning before its first action,
// with the server's settings and with reasoning turned off. Throwaway user, deleted afterwards.
//   node scripts/agent-think-probe.mjs [rounds]
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const SERVER = "https://mutter-agent.pranshukr006.workers.dev";
const rounds = Number(process.argv[2] || 3);
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const email = `mutter-thinkprobe-${Date.now()}@example.com`, password = `Probe-${Math.random().toString(36).slice(2)}A1`;
const { data: made, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw error;
const system = "You operate the user's Android phone. Reply in plain text with actions only, one per line: tap <n>, type \"<text>\", open \"<app>\", confirm \"<what>\", done \"<few words>\".";
const user = `Instruction: email Sarthak asking how he is doing
Steps already taken:
tap 34 (Compose) -> ok
Screen: 413x919 points, app com.google.android.gm, keyboard up
Elements:
1 Button "Navigate up" at 28,80
4 Button "Send" at 341,80
8 TextField "To" at 206,197
12 TextField "Subject" at 206,254
13 TextField "Compose email" at 206,342`;
try {
    const { data: login } = await createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
        .auth.signInWithPassword({ email, password });
    const { models } = await (await fetch(`${SERVER}/api/agent/config`, { headers: { Authorization: `Bearer ${login.session.access_token}` } })).json();
    const base = models[0];
    const variants = { "off (server)": {}, "effort low": { reasoning: { effort: "low" } }, "effort minimal": { reasoning: { effort: "minimal" } }, "max 150": { reasoning: { max_tokens: 150 } }, "on": { reasoning: { enabled: true } } };
    for (const [name, extra] of Object.entries(variants)) {
        for (let r = 0; r < rounds; r++) {
            const t0 = Date.now();
            const res = await fetch(`${SERVER}/v1/chat/completions`, { method: "POST",
                headers: { Authorization: `Bearer ${login.session.access_token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model: base.model, stream: true, ...base.extraBody, ...extra,
                    messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
            let text = "", reasoning = 0, first = null, buf = "";
            for await (const chunk of res.body) {
                buf += Buffer.from(chunk).toString();
                for (const line of buf.split("\n").slice(0, -1)) {
                    if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
                    try { const d = JSON.parse(line.slice(5)).choices?.[0]?.delta || {};
                        reasoning += (d.reasoning || d.reasoning_content || "").length;
                        if (d.content) { if (first === null) first = Date.now() - t0; text += d.content; } } catch {}
                }
                buf = buf.slice(buf.lastIndexOf("\n") + 1);
            }
            console.log(name.padEnd(14), res.status, "first action", first, "ms, total", Date.now() - t0, "ms, reasoning chars", reasoning, "|", text.replace(/\s+/g, " ").slice(0, 70));
        }
    }
} finally {
    await admin.auth.admin.deleteUser(made.user.id);
}
