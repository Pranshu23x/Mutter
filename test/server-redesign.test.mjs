// Tests the redesign branch's server changes (history paging, the recording link,
// output-language translation) with Supabase, Groq and auth faked: no network, no keys.
//   npm run test:server
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = (p) => pathToFileURL(path.join(repo, p)).href;
const requireFromRepo = createRequire(path.join(repo, "package.json"));

// ---- fakes
let groqCalls = [];
let groqReply = async () => "";
mock.module(url("node_modules/groq-sdk/index.mjs"), {
  namedExports: {
    Groq: class {
      constructor() {
        this.chat = {
          completions: {
            create: async (args) => {
              groqCalls.push(args);
              return { choices: [{ message: { content: await groqReply(args) } }] };
            },
          },
        };
      }
    },
  },
});
mock.module(url("utils/apiKeyRotator.js"), {
  namedExports: {
    isRateLimitError: () => false,
    KeyRotator: class {
      keys = ["test-key"];
      run(fn) {
        return fn("test-key");
      }
    },
  },
});

let dbResult = () => ({ data: [], error: null });
let dbCalls = [];
function queryBuilder() {
  const b = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return (res, rej) => Promise.resolve(dbResult()).then(res, rej);
        if (prop === "maybeSingle") return () => Promise.resolve(dbResult());
        return (...args) => {
          dbCalls.push([prop, ...args]);
          return b;
        };
      },
    }
  );
  return b;
}
mock.module(url("db/supabase.js"), {
  exports: { default: {
    from: (table) => {
      dbCalls.push(["from", table]);
      return queryBuilder();
    },
    storage: {
      from: (bucket) => ({
        upload: async (p) => {
          dbCalls.push(["upload", bucket, p]);
          return { error: null };
        },
        createSignedUrl: async (p, ttl) => ({ data: { signedUrl: `https://signed/${bucket}/${p}?ttl=${ttl}` }, error: null }),
      }),
    },
  } },
});
const signedIn = (req, _res, next) => {
  req.user = { id: "user-1", user_metadata: {} };
  next();
};
mock.module(url("middleware/auth.js"), {
  namedExports: { authenticate: signedIn, authenticateDictation: signedIn },
});
mock.module(url("middleware/wordLimiter.js"), {
  namedExports: {
    checkWordLimit: (req, _res, next) => {
      req.wordUsage = 0;
      next();
    },
  },
});
let usageUpdates = [];
mock.module(url("db/wordUsage.js"), {
  namedExports: {
    getTodayUsage: async () => 0,
    updateTodayUsage: async (userId, words) => usageUpdates.push([userId, words]),
  },
});

// Sarvam's streaming socket, as transcribeViaWebSocket drives it: one "data"
// message with the transcript after the audio is flushed.
let sarvamTranscript = "can you send me the report by thursday no wait friday";
let sarvamAudioBytes = 0;
let sarvamCloseReason = null; // set: Sarvam accepts the connection, then hangs up with this reason
mock.module(url("node_modules/sarvamai/dist/esm/index.mjs"), {
  namedExports: {
    SarvamAIClient: class {
      constructor() {
        this.speechToTextTranslateStreaming = {
          connect: async () => {
            const handlers = {};
            return {
              on: (event, cb) => (handlers[event] = cb),
              waitForOpen: async () => {
                if (sarvamCloseReason !== null) setTimeout(() => handlers.close?.({ code: 1003, reason: sarvamCloseReason }), 5);
              },
              translate: ({ audio }) => (sarvamAudioBytes = Buffer.from(audio, "base64").length),
              flush: () =>
                setTimeout(
                  () => handlers.message?.({ type: "data", data: { transcript: sarvamTranscript, language_probability: 0.9 } }),
                  10
                ),
              close: () => {},
            };
          },
        };
      }
    },
  },
});

const express = requireFromRepo("express");
const { default: translations } = await import(url("routes/translations.js"));
const { default: speechRoutes } = await import(url("services/speech.js"));
const persona = await import(url("services/persona.js"));

const app = express();
app.use("/api/translations", translations);
app.use("/api", speechRoutes);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/translations`;
const apiBase = `http://127.0.0.1:${server.address().port}/api`;

// The phone's upload: a 16 kHz mono WAV as "file", with "persona" and "output" fields.
function phoneUpload({ persona = "Work", output } = {}) {
  const samples = 16000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  const form = new FormData();
  form.append("file", new Blob([wav], { type: "audio/wav" }), "recording.wav");
  form.append("persona", persona);
  if (output) form.append("output", output);
  return fetch(`${apiBase}/speech-to-text-translate`, { method: "POST", body: form });
}
test.after(() => server.close());

const call = (name) => dbCalls.find((c) => c[0] === name);

test("GET / pages back with limit and before", async () => {
  dbCalls = [];
  dbResult = () => ({ data: [{ id: 1 }], error: null });
  const res = await fetch(`${base}?limit=200&before=2026-12-01T10:00:00Z`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), [{ id: 1 }]);
  assert.deepEqual(call("limit"), ["limit", 200]);
  assert.deepEqual(call("lt"), ["lt", "created_at", "2026-12-01T10:00:00.000Z"]);
  assert.deepEqual(call("eq"), ["eq", "user_id", "user-1"]);
});

test("GET / keeps the old default of 50 and caps at 500", async () => {
  dbCalls = [];
  await fetch(base);
  assert.deepEqual(call("limit"), ["limit", 50]);
  assert.equal(call("lt"), undefined);
  dbCalls = [];
  await fetch(`${base}?limit=99999&before=not-a-date`);
  assert.deepEqual(call("limit"), ["limit", 500]);
  assert.equal(call("lt"), undefined);
});

test("GET /:id/audio answers 404 JSON when nothing was saved", async () => {
  dbResult = () => ({ data: { audio_url: null }, error: null });
  const res = await fetch(`${base}/42/audio`);
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /No recording/);
});

test("GET /:id/audio gives a short-lived link to the user's own recording", async () => {
  dbCalls = [];
  dbResult = () => ({ data: { audio_url: "user-1/123.webm" }, error: null });
  const res = await fetch(`${base}/42/audio`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).url, "https://signed/audio-recordings/user-1/123.webm?ttl=600");
  assert.ok(dbCalls.some((c) => c[0] === "eq" && c[1] === "user_id" && c[2] === "user-1"));
  assert.ok(dbCalls.some((c) => c[0] === "eq" && c[1] === "id" && c[2] === "42"));
});

test("translateOutput: English and unknown codes skip the model", async () => {
  groqCalls = [];
  assert.equal(await persona.translateOutput("Hello there.", "en"), "Hello there.");
  assert.equal(await persona.translateOutput("Hello there.", "xx"), "Hello there.");
  assert.equal(groqCalls.length, 0);
});

test("translateOutput: translates and strips the <text> wrapper", async () => {
  groqCalls = [];
  groqReply = async () => "<text>\nमैं कल आऊँगा।\n</text>";
  assert.equal(await persona.translateOutput("I will come tomorrow.", "hi"), "मैं कल आऊँगा।");
  assert.equal(groqCalls.length, 1);
  assert.match(groqCalls[0].messages[0].content, /Hindi \(Devanagari script\)/);
  assert.match(groqCalls[0].messages[1].content, /<text>\nI will come tomorrow\.\n<\/text>/);
});

test("translateOutput: Hinglish asks for Roman letters", async () => {
  groqCalls = [];
  groqReply = async () => "Main kal aaunga.";
  assert.equal(await persona.translateOutput("I will come tomorrow.", "Hinglish"), "Main kal aaunga.");
  assert.match(groqCalls[0].messages[0].content, /Roman\/Latin letters/);
});

test("translateOutput: blank, runaway or failed replies keep the cleaned text", async () => {
  groqReply = async () => "   ";
  assert.equal(await persona.translateOutput("Send it by Friday.", "fr"), "Send it by Friday.");
  groqReply = async () => "x".repeat(2000);
  assert.equal(await persona.translateOutput("Send it by Friday.", "fr"), "Send it by Friday.");
  groqReply = async () => {
    throw new Error("rate limited");
  };
  assert.equal(await persona.translateOutput("Send it by Friday.", "fr"), "Send it by Friday.");
});

test("translateOutput: removes em dashes from the translation", async () => {
  groqReply = async () => "Envoie-le vendredi — merci.";
  const out = await persona.translateOutput("Send it Friday, thanks.", "fr");
  assert.ok(!out.includes("—"), out);
});

test("rewrite: short clips skip cleanup but are still translated", async () => {
  groqCalls = [];
  groqReply = async () => "नमस्ते";
  assert.equal(await persona.rewrite("hello", { outputLanguage: "hi" }), "नमस्ते");
  assert.equal(groqCalls.length, 1);
  assert.match(groqCalls[0].messages[0].content, /professional translator/);
});

test("rewrite: longer speech is cleaned up first, then translated", async () => {
  groqCalls = [];
  groqReply = async (args) =>
    /professional translator/.test(args.messages[0].content) ? "Envoie-le vendredi." : "Send it by Friday.";
  const out = await persona.rewrite("send it by thursday no wait friday", { style: "Work", outputLanguage: "fr" });
  assert.equal(out, "Envoie-le vendredi.");
  assert.equal(groqCalls.length, 2);
  assert.match(groqCalls[0].messages[0].content, /Self-corrections/);
});

test("rewrite: English output makes exactly one (cleanup) call", async () => {
  groqCalls = [];
  groqReply = async () => "Send it by Friday.";
  assert.equal(await persona.rewrite("send it by thursday no wait friday", { outputLanguage: "en" }), "Send it by Friday.");
  assert.equal(groqCalls.length, 1);
});

test("upload with output=hi: cleaned, translated, and saved as Hindi", async () => {
  groqCalls = [];
  dbCalls = [];
  usageUpdates = [];
  dbResult = () => ({ data: { id: 77 }, error: null });
  groqReply = async (args) =>
    /professional translator/.test(args.messages[0].content)
      ? "क्या आप शुक्रवार तक रिपोर्ट भेज सकते हैं?"
      : "Can you send me the report by Friday?";
  const res = await phoneUpload({ persona: "Work", output: "hi" });
  assert.equal(res.status, 200);
  const data = await res.json();
  // Exactly the fields the phone reads (mobile/db/dictations.js retryDictation).
  assert.equal(data.transcript, "can you send me the report by thursday no wait friday");
  assert.equal(data.parsedOutput, "क्या आप शुक्रवार तक रिपोर्ट भेज सकते हैं?");
  assert.equal(data.outputLanguage, "hi");
  assert.ok(sarvamAudioBytes > 32000, `audio reached the speech service (${sarvamAudioBytes} bytes)`);
  assert.equal(groqCalls.length, 2);
  assert.deepEqual(usageUpdates, [["user-1", 11]]); // words spoken count against the daily limit
  await new Promise((r) => setTimeout(r, 50));
  const insert = dbCalls.find((c) => c[0] === "insert");
  assert.equal(insert[1].language_code, "hi");
  assert.equal(insert[1].translated_text, "क्या आप शुक्रवार तक रिपोर्ट भेज सकते हैं?");
  assert.ok(dbCalls.some((c) => c[0] === "upload" && c[1] === "audio-recordings"), "recording kept on the account");
});

test("upload with no output field stays English (older app versions)", async () => {
  groqCalls = [];
  dbCalls = [];
  groqReply = async () => "Can you send me the report by Friday?";
  const res = await phoneUpload({ persona: "Email" });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.parsedOutput, "Can you send me the report by Friday?");
  assert.equal(data.outputLanguage, "en");
  assert.equal(groqCalls.length, 1);
});

test("upload rejects an unknown style", async () => {
  const res = await phoneUpload({ persona: "Poetry", output: "fr" });
  assert.equal(res.status, 400);
});

// ---- Sarvam hanging up (what it really sends when the account has no credits left)
const NO_CREDITS = "Credits exhausted. Add credits in the API Dashboard. (request_id: 1)";
const withSarvamClosing = async (reason, fn) => {
  sarvamCloseReason = reason;
  try { return await fn(); } finally { sarvamCloseReason = null; }
};

test("upload with no speech credits: a quick, clear 503 that doesn't show users the billing reason", async () => {
  usageUpdates = [];
  const started = Date.now();
  const res = await withSarvamClosing(NO_CREDITS, () => phoneUpload());
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "Mutter is down right now. Your recording is saved.", code: "SPEECH_UNAVAILABLE" });
  assert.ok(Date.now() - started < 1500, "answered at once");
  assert.deepEqual(usageUpdates, [], "no words counted");
});

test("upload when Sarvam hangs up for no stated reason can still be retried", async () => {
  const res = await withSarvamClosing("", () => phoneUpload());
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, undefined);
});

const { createStreamingSession } = await import(url("services/sarvam.js"));
test("live session with no credits: reports it before stop(), ignores later audio, and stop() rejects", async () => {
  let failed;
  const session = await withSarvamClosing(NO_CREDITS, async () => {
    const s = await createStreamingSession({ apiKey: "k", onFailed: (err) => (failed = err) });
    await new Promise((r) => setTimeout(r, 30));
    return s;
  });
  assert.equal(failed?.code, "SPEECH_UNAVAILABLE");
  session.sendAudioChunk(Buffer.alloc(3200));
  await assert.rejects(session.stop(), /Credits exhausted/);
});

// ---- Claude through the owner's claude-max-api-proxy (CLAUDE_RELAY_URL), Groq as fallback
import http from "node:http";
let relayRequests = [];
let relayHandler = (_body, res) => res.end(JSON.stringify({ choices: [{ message: { content: "From Claude." } }] }));
const relay = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    relayRequests.push({ path: req.url, auth: req.headers.authorization, body });
    res.setHeader("Content-Type", "application/json");
    relayHandler(body, res);
  });
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
test.after(() => relay.close());
const withRelay = async (fn) => {
  process.env.CLAUDE_RELAY_URL = `http://127.0.0.1:${relay.address().port}/`;
  process.env.CLAUDE_RELAY_TOKEN = "relay-secret";
  process.env.CLAUDE_TIMEOUT_MS = "300";
  try { return await fn(); } finally {
    delete process.env.CLAUDE_RELAY_URL;
    delete process.env.CLAUDE_RELAY_TOKEN;
    delete process.env.CLAUDE_TIMEOUT_MS;
  }
};

test("Claude relay: the cleanup is written by Claude and Groq is not called", async () => {
  groqCalls = [];
  relayRequests = [];
  relayHandler = (_b, res) => res.end(JSON.stringify({ choices: [{ message: { content: "Can you send me the report by Friday?" } }] }));
  const out = await withRelay(() => persona.rewrite("can you send me the report by thursday no wait friday"));
  assert.equal(out, "Can you send me the report by Friday?");
  assert.equal(groqCalls.length, 0);
  assert.equal(relayRequests.length, 1);
  assert.equal(relayRequests[0].path, "/v1/chat/completions");
  assert.equal(relayRequests[0].auth, "Bearer relay-secret");
  assert.equal(relayRequests[0].body.model, "claude-sonnet-4");
  assert.equal(relayRequests[0].body.stream, false);
  assert.match(relayRequests[0].body.messages[0].content, /transcript cleanup engine/);
});

test("Claude relay: an error or an empty reply falls back to Groq", async () => {
  for (const handler of [
    (_b, res) => { res.statusCode = 500; res.end("{}"); },
    (_b, res) => res.end(JSON.stringify({ choices: [{ message: { content: "  " } }] })),
  ]) {
    groqCalls = [];
    relayHandler = handler;
    groqReply = async () => "Send it by Friday.";
    assert.equal(await withRelay(() => persona.rewrite("send it by thursday no wait friday")), "Send it by Friday.");
    assert.equal(groqCalls.length, 1);
  }
});

test("Claude relay: no answer in time falls back to Groq", async () => {
  groqCalls = [];
  relayHandler = (_b, res) => setTimeout(() => res.end("{}"), 1500);
  groqReply = async () => "Send it by Friday.";
  const started = Date.now();
  assert.equal(await withRelay(() => persona.rewrite("send it by thursday no wait friday")), "Send it by Friday.");
  assert.ok(Date.now() - started < 1200, "did not wait for the slow relay");
  assert.equal(groqCalls.length, 1);
});

test("Claude relay: the phone's upload with output=hi is cleaned and translated by Claude", async () => {
  groqCalls = [];
  relayRequests = [];
  dbResult = () => ({ data: { id: 78 }, error: null });
  relayHandler = (body, res) => res.end(JSON.stringify({ choices: [{ message: { content:
    /professional translator/.test(body.messages[0].content) ? "क्या आप शुक्रवार तक रिपोर्ट भेज सकते हैं?" : "Can you send me the report by Friday?" } }] }));
  const res = await withRelay(() => phoneUpload({ persona: "Work", output: "hi" }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.parsedOutput, "क्या आप शुक्रवार तक रिपोर्ट भेज सकते हैं?");
  assert.equal(data.outputLanguage, "hi");
  assert.equal(relayRequests.length, 2);
  assert.equal(groqCalls.length, 0);
});

// Live check against a real proxy (skipped unless asked):
//   CLAUDE_LIVE_URL=http://127.0.0.1:3456 CLAUDE_LIVE_TOKEN=<proxy API key> npm run test:server
test("Claude relay LIVE: a real speech upload comes back cleaned and in Hindi", { skip: !process.env.CLAUDE_LIVE_URL }, async () => {
  groqCalls = [];
  groqReply = async () => { throw new Error("Groq must not be needed in the live check"); };
  process.env.CLAUDE_RELAY_URL = process.env.CLAUDE_LIVE_URL;
  process.env.CLAUDE_RELAY_TOKEN = process.env.CLAUDE_LIVE_TOKEN || "";
  process.env.CLAUDE_TIMEOUT_MS = "60000";
  try {
    sarvamTranscript = "um so can you uh send me the report by thursday no wait friday and also cc rahul thanks";
    const started = Date.now();
    const res = await phoneUpload({ persona: "Work", output: "hi" });
    const data = await res.json();
    console.log(`  live: ${Date.now() - started} ms\n  heard: ${data.transcript}\n  wrote: ${data.parsedOutput}`);
    assert.equal(res.status, 200);
    assert.match(data.parsedOutput, /[ऀ-ॿ]/, "written in Devanagari");
    assert.doesNotMatch(data.parsedOutput, /गुरुवार/, "the corrected day (Thursday) is gone");
    assert.equal(groqCalls.length, 0);
  } finally {
    delete process.env.CLAUDE_RELAY_URL;
    delete process.env.CLAUDE_RELAY_TOKEN;
    delete process.env.CLAUDE_TIMEOUT_MS;
    sarvamTranscript = "can you send me the report by thursday no wait friday";
  }
});
