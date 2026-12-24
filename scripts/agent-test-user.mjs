// Throwaway Supabase user for emulator tests: `create` prints an access token, `delete` removes every such user.
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
const opts = { auth: { persistSession: false } };
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opts);
if (process.argv[2] === "delete") {
    const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
    for (const u of data.users.filter((u) => u.email?.startsWith("mutter-emutest-"))) await admin.auth.admin.deleteUser(u.id);
    console.log("deleted");
} else {
    const email = `mutter-emutest-${Date.now()}@example.com`, password = `Probe-${Math.random().toString(36).slice(2)}A1`;
    const { error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    const { data } = await createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opts).auth.signInWithPassword({ email, password });
    console.log(data.session.access_token);
}
