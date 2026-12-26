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
        createSignedUrl: async (p, ttl) => ({ data: { signedUrl: `https://signed/${bucket}/${p}?ttl=${ttl}` }, error: null }),
      }),
    },
  } },
});
mock.module(url("middleware/auth.js"), {
  namedExports: {
    authenticate: (req, _res, next) => {
      req.user = { id: "user-1" };
      next();
    },
  },
});

const express = requireFromRepo("express");
const { default: translations } = await import(url("routes/translations.js"));
const persona = await import(url("services/persona.js"));

const app = express();
app.use("/api/translations", translations);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/translations`;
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
