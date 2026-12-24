// middlwware to verify: Ohh , so bascially middleware is verifiying that okay this user is logged in, show his stuff


import crypto from "node:crypto";
import supabase from "../db/supabase.js";

// The bubble runs without the app, so it can't renew the app's one-hour login. It gets a key of its own,
// "md1.<user>.<expiry ms>.<signature>", good for 30 days and accepted on the two dictation paths only.
const DEVICE_TOKEN_MS = 30 * 86_400_000;
const sign = (text) => crypto.createHmac("sha256", process.env.SUPABASE_SECRET_KEY).update(text).digest("hex");

export function deviceToken(userId) {
    const body = `md1.${userId}.${Date.now() + DEVICE_TOKEN_MS}`;
    return `${body}.${sign(body)}`;
}

async function deviceUser(token) {
    const [, userId, until, mac = ""] = token.split(".");
    const expected = sign(`md1.${userId}.${until}`);
    const valid = Number(until) > Date.now() && mac.length === expected.length
        && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected));
    if (!valid) return { data: { user: null } };
    return supabase.auth.admin.getUserById(userId); // a deleted account stops working at once
}

// Verifies a bearer token and resolves the user's plan. Shared by the Express
// `authenticate` middleware (HTTP routes) and the WebSocket streaming handler,
// which has no middleware chain of its own to hook into.
export async function authenticateToken(token, { allowDevice = false } = {}) {
    const { data: { user }, error } = allowDevice && token.startsWith("md1.")
        ? await deviceUser(token)
        : await supabase.auth.getUser(token);
    if (error || !user) {
        throw new Error("User not found");
    }

    // Fetch the user's subscription plan from the subscription table.
    // Prefer an "active" row first — a lazy-init placeholder (status "inactive",
    // plan "free") can be created *after* a real paid subscription already exists
    // (e.g. a stray/duplicate init call), and picking "whatever row is newest"
    // regardless of status would then hide an actually-active Pro subscription
    // behind a newer placeholder. Only fall back to "latest row, any status" —
    // and then lazy-init — when there's truly no active subscription.
    let { data: sub } = await supabase
        .from("subscription")
        .select("plan")
        .eq("user_id", user.id)
        .eq("status", "active")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

    if (!sub) {
        ({ data: sub } = await supabase
            .from("subscription")
            .select("plan")
            .eq("user_id", user.id)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle());
    }

    // If no subscription row exists, create one with free plan (lazy init)
    if (!sub) {
        await supabase
            .from("subscription")
            .insert({
                user_id: user.id,
                plan: "free",
                status: "inactive",
            });
        sub = { plan: "free" };
    }

    user.plan = sub.plan || "free";
    return user;
}

const middleware = (options) => async function (req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ error: "No bearer token exists" });
    }

    const token = authHeader.split(" ")[1];

    try {
        req.user = await authenticateToken(token, options);
        next();
    } catch (err) {
        return res.status(401).json({ error: err.message });
    }
}

export const authenticate = middleware();
export const authenticateDictation = middleware({ allowDevice: true });
