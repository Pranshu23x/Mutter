// Checks the agent server's per-IP daily task cap with a throwaway signed-in user:
// a task already counted keeps working; a new task past the cap gets 429. Deletes the user after.
//   node scripts/agent-cap-probe.mjs        (needs SUPABASE_URL and SUPABASE_SECRET_KEY in .env)
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const AGENT = "https://mutter-agent.pranshukr006.workers.dev/v1/chat/completions";
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const email = `mutter-capprobe-${Date.now()}@example.com`, password = `Probe-${Math.random().toString(36).slice(2)}A1`;
const { data: made, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw error;
try {
    const { data: login, error: e2 } = await createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
        .auth.signInWithPassword({ email, password });
    if (e2) throw e2;
    const call = async (taskId) => {
        const r = await fetch(AGENT, { method: "POST", headers: { Authorization: `Bearer ${login.session.access_token}`, "X-Task-Id": taskId, "Content-Type": "application/json" },
            body: JSON.stringify({ model: "not-a-model", messages: [] }) });
        return `${r.status} ${(await r.text()).slice(0, 110)}`;
    };
    for (const id of process.argv.slice(2)) console.log(`${id}: ${await call(id)}`);
} finally {
    await admin.auth.admin.deleteUser(made.user.id);
}
