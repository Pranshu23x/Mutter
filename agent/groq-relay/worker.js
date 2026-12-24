// Forwards the agent's Groq chat calls from Cloudflare's network, for networks whose
// egress IP Groq blocks. Separate from mutter-api. Holds no key: the caller's own
// Groq key must be in the request, so it can't be used as a free proxy.
export default {
    async fetch(request) {
        const { pathname } = new URL(request.url);
        if (request.method !== "POST" || pathname !== "/openai/v1/chat/completions") return new Response("not found", { status: 404 });
        const auth = request.headers.get("Authorization");
        if (!auth?.startsWith("Bearer ")) return new Response("unauthorized", { status: 401 });
        return fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: auth, "Content-Type": "application/json" },
            body: request.body,
        });
    },
};
