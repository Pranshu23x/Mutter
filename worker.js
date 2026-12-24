// Cloudflare Workers entry. Same Express app as server.js (local dev); only the
// /api/speech-stream WebSocket is wired natively since Workers has no `ws` server.
import { httpServerHandler } from "cloudflare:node";
import app from "./app.js";
import { handleStreamConnection } from "./services/speechStream.js";

app.listen(3000);
const express = httpServerHandler({ port: 3000 });

// The subset of the `ws` socket API that handleStreamConnection uses.
function wsAdapter(socket, ctx) {
    const listeners = { message: [], close: [] };
    socket.addEventListener("message", (e) => {
        const isBinary = typeof e.data !== "string";
        const data = isBinary ? Buffer.from(e.data) : e.data;
        for (const fn of listeners.message) fn(data, isBinary);
    });
    socket.addEventListener("close", () => {
        for (const fn of listeners.close) fn();
        try { socket.close(); } catch { /* already closed */ }
    });
    return {
        OPEN: 1,
        get readyState() { return socket.readyState; },
        on(event, fn) { listeners[event]?.push(fn); },
        send: (data) => socket.send(data),
        close: (code, reason) => { try { socket.close(code, reason); } catch { /* already closed */ } },
        waitUntil: (promise) => ctx.waitUntil(promise),
    };
}

// Beta cap: at most SIGNUPS_PER_IP_PER_DAY new accounts a day from one IP address, counted in the
// mutter-beta database (site/schema.sql). The address is stored only as a hash.
async function signupIpHash(request) {
    const day = new Date().toISOString().slice(0, 10);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}:${request.headers.get("CF-Connecting-IP") || ""}`));
    return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function cappedSignup(request, env, ctx) {
    const ip = await signupIpHash(request);
    const { n } = await env.BETA_DB.prepare("SELECT COUNT(*) AS n FROM mutter_signups WHERE ip_hash = ? AND at >= date('now')").bind(ip).first();
    if (n >= Number(env.SIGNUPS_PER_IP_PER_DAY || 3)) {
        return Response.json({ error: "Too many new accounts from this network today. Try again tomorrow." }, { status: 429 });
    }
    const response = await express.fetch(request, env, ctx);
    if (response.status === 201) ctx.waitUntil(env.BETA_DB.prepare("INSERT INTO mutter_signups (ip_hash) VALUES (?)").bind(ip).run());
    return response;
}

export default {
    fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname === "/api/speech-stream" && request.headers.get("Upgrade") === "websocket") {
            const [client, server] = Object.values(new WebSocketPair());
            server.accept();
            const req = { url: request.url, headers: { authorization: request.headers.get("Authorization") || undefined } };
            ctx.waitUntil(
                handleStreamConnection(wsAdapter(server, ctx), req).catch((err) => {
                    console.error("[stream] crashed:", err);
                    try { server.close(1011, "internal error"); } catch { /* already closed */ }
                })
            );
            return new Response(null, { status: 101, webSocket: client });
        }
        if (url.pathname === "/api/auth/signup" && request.method === "POST" && env.BETA_DB) return cappedSignup(request, env, ctx);
        return express.fetch(request, env, ctx);
    },
};
