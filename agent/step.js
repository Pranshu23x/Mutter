// One agent step: the phone sends what's on screen, the model decides the next actions,
// and each action comes back with a risk flag from the deterministic gate (not the model).
// The phone runs them, reads the new screen, and calls again until an action is `done`.

import { Groq } from "groq-sdk";
import { KeyRotator } from "../utils/apiKeyRotator.js";
import { SYSTEM_PROMPT, userText } from "./prompt.js";
import { parseActions } from "./actions.js";
import { riskOf } from "./riskGate.js";

// Made on first use: on Workers, secrets may be set after the code is deployed.
let rotator;
const groqKeys = () => (rotator ??= new KeyRotator("Groq", "GROQ"));
const clients = new Map();
const clientFor = (apiKey) => {
    if (!clients.has(apiKey)) clients.set(apiKey, new Groq({ apiKey, baseURL: process.env.AGENT_GROQ_BASE_URL || undefined, maxRetries: groqKeys().keys.length > 1 ? 0 : 2 }));
    return clients.get(apiKey);
};

export async function agentStep({ instruction, unfinished = false, history = [], observation, conversation = "" }) {
    const ask = (temperature = 0) => groqKeys().run((apiKey) => clientFor(apiKey).chat.completions.create({
        model: process.env.AGENT_MODEL || "openai/gpt-oss-20b",
        messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: userText({ instruction, unfinished, history, observation, conversation }) },
        ],
        temperature,
        max_completion_tokens: 1024,
        reasoning_effort: "low", // same reason as persona.js: higher effort can burn the whole budget
    }));
    // gpt-oss occasionally emits a stray tool call, which Groq rejects; one varied retry clears it
    // (at temperature 0 the retry would repeat the same call).
    const completion = await ask().catch((err) => {
        if (err?.error?.error?.code === "tool_use_failed" || /tool_use_failed/.test(err?.message)) return ask(0.7);
        throw err;
    });
    const raw = completion.choices[0].message.content || "";
    const actions = parseActions(raw).map((action) => ({ ...action, risk: riskOf(action, observation) }));
    return { actions, raw };
}
