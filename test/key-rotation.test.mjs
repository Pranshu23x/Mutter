// Sarvam key rotation, with the real KeyRotator and a fake Sarvam that behaves like the real one: a key with no
// credits is accepted, then hung up on ~0.1 s later. No network, no real keys.   npm run test:server
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = (p) => pathToFileURL(path.join(repo, p)).href;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const NO_CREDITS = "Credits exhausted. Add credits in the API Dashboard. (request_id: 1)";

for (const name of Object.keys(process.env)) if (name.startsWith("SARVAM_API_KEY")) delete process.env[name];
process.env.SARVAM_API_KEY = "key-one";
process.env.SARVAM_API_KEY_2 = "key-two";
process.env.SARVAM_API_KEY_3 = "key-three";

let empty = new Set(); // keys without credits
let used = []; // keys in the order they were connected with
let heard = {}; // key -> audio bytes it received while open
mock.module(url("services/persona.js"), {
  namedExports: { rewrite: async (text) => text, normalizeOutputLanguage: () => "en" },
});
mock.module(url("node_modules/sarvamai/dist/esm/index.mjs"), {
  namedExports: {
    SarvamAIClient: class {
      speechToTextTranslateStreaming = {
        connect: async ({ "Api-Subscription-Key": key }) => {
          const on = {};
          let open = true;
          used.push(key);
          heard[key] = 0;
          const hangUp = () => { open = false; on.close?.({ code: 1003, reason: NO_CREDITS }); };
          const mustBeOpen = () => { if (!open) throw new Error("Socket is not open."); };
          return {
            on: (event, cb) => (on[event] = cb),
            waitForOpen: async () => { if (empty.has(key)) setTimeout(hangUp, 100); },
            translate: ({ audio }) => { mustBeOpen(); heard[key] += Buffer.from(audio, "base64").length; },
            flush: () => {
              mustBeOpen();
              if (!empty.has(key)) setTimeout(() => on.message?.({ type: "data", data: { transcript: `heard ${heard[key]}` } }), 10);
            },
            close: () => (open = false),
          };
        },
      };
    },
  },
});
const { createRotatingSession, sarvamKeys, translateSpeech } = await import(url("services/sarvam.js"));

const chunk = Buffer.alloc(3200);
beforeEach(() => {
  empty = new Set(); used = []; heard = {};
  sarvamKeys.index = 0;
  sarvamKeys.cooldownUntil.fill(0);
});

test("live: a key refused while talking is swapped and no audio is lost", async () => {
  empty = new Set(["key-one"]);
  let failed = null;
  const s = await createRotatingSession({ onFailed: (e) => (failed = e) });
  for (let i = 0; i < 10; i++) { s.sendAudioChunk(chunk); await wait(25); }
  assert.equal((await s.stop()).transcript, "heard 32000");
  assert.deepEqual(used, ["key-one", "key-two"]);
  assert.equal(failed, null, "the user is told nothing");
});

test("live: a key refused after the user finished is swapped too", async () => {
  empty = new Set(["key-one"]);
  const s = await createRotatingSession();
  for (let i = 0; i < 10; i++) s.sendAudioChunk(chunk);
  assert.equal((await s.stop()).transcript, "heard 32000");
  assert.deepEqual(used, ["key-one", "key-two"]);
});

test("live: two dead keys in a row, then the next dictation goes straight to the good one", async () => {
  empty = new Set(["key-one", "key-two"]);
  const s = await createRotatingSession();
  for (let i = 0; i < 10; i++) { s.sendAudioChunk(chunk); await wait(5); }
  assert.equal((await s.stop()).transcript, "heard 32000");
  assert.deepEqual(used, ["key-one", "key-two", "key-three"]);
  used = [];
  const next = await createRotatingSession();
  next.sendAudioChunk(chunk);
  assert.equal((await next.stop()).transcript, "heard 3200");
  assert.deepEqual(used, ["key-three"]);
});

test("live: when every key is dead it says so once, tries each key once, and stop() rejects", async () => {
  empty = new Set(["key-one", "key-two", "key-three"]);
  const failures = [];
  const s = await createRotatingSession({ onFailed: (e) => failures.push(e.code) });
  s.sendAudioChunk(chunk);
  await wait(450);
  assert.deepEqual(failures, ["SPEECH_UNAVAILABLE"]);
  assert.deepEqual(used, ["key-one", "key-two", "key-three"]);
  await assert.rejects(s.stop(), /Credits exhausted/);
  assert.equal(used.length, 3);
});

test("live: cancelling stops the switching", async () => {
  empty = new Set(["key-one"]);
  const s = await createRotatingSession();
  s.sendAudioChunk(chunk);
  s.cancel();
  await wait(200);
  assert.deepEqual(used, ["key-one"]);
});

test("upload: moves to the next key as well", async () => {
  empty = new Set(["key-one"]);
  const result = await translateSpeech({ buffer: Buffer.alloc(6400) }, {});
  assert.equal(result.transcript, "heard 6400");
  assert.deepEqual(used, ["key-one", "key-two"]);
});
