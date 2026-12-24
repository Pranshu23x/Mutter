// Offline checks for the agent's parser and risk gate (no model, no network).
// Run: node scripts/agent-selftest.mjs
import assert from "node:assert/strict";
import { parseActionLine, parseActions, formatAction } from "../agent/actions.js";
import { riskOf, words } from "../agent/riskGate.js";

// --- parser ---
assert.deepEqual(parseActionLine("tap 12"), { type: "tap", index: 12 });
assert.deepEqual(parseActionLine("  - tap_xy 100 220.5"), { type: "tap_xy", x: 100, y: 220.5 });
assert.deepEqual(parseActionLine('type "say \\"hi\\""'), { type: "type", text: 'say "hi"' });
assert.deepEqual(parseActionLine('open "Calculator"'), { type: "open", app: "Calculator" });
assert.deepEqual(parseActionLine("wait"), { type: "wait", seconds: 0 });
assert.deepEqual(parseActionLine("wait 99"), { type: "wait", seconds: 10 }); // capped
assert.deepEqual(parseActionLine('done "multiplied"'), { type: "done", summary: "multiplied" });
assert.equal(parseActionLine("Sure! Here is what I'll do:"), null);
assert.equal(parseActions("Okay\ntap 1\n\n`enter`\nhome").length, 3);
for (const line of ["tap 3", 'type "a \\"b\\""', "swipe up", 'open "Maps"', "enter", 'done "x"']) {
    assert.equal(formatAction(parseActionLine(line)), line); // round trip
}

// --- risk gate ---
assert.deepEqual(words("sendButton"), ["send", "button"]);
const el = (index, kind, label, frame = { x: index * 50, y: 0, w: 40, h: 40 }) => ({ index, kind, label, frame });
const screen = (...elements) => ({ width: 390, height: 844, elements });

const chat = screen(el(1, "TextField", "iMessage"), el(2, "Button", "Send"), el(3, "Button", "Back"));
assert.equal(riskOf({ type: "tap", index: 2 }, chat), "Tap Send");
assert.equal(riskOf({ type: "tap", index: 1 }, chat), null);      // focusing the message box is safe
assert.equal(riskOf({ type: "tap", index: 3 }, chat), null);
assert.equal(riskOf({ type: "enter" }, chat), "Send with the Return key");

const calc = screen(el(1, "Key", "Delete"), el(2, "Key", "7"));
assert.equal(riskOf({ type: "tap", index: 1 }, calc), null);      // Calculator's Delete is a key
assert.equal(riskOf({ type: "enter" }, screen(el(1, "SearchField", "Search"))), null); // plain search

// A tap on the price text inside a "Pay" button presses the button.
const pay = screen({ index: 1, kind: "Button", label: "Pay", frame: { x: 0, y: 0, w: 200, h: 60 } },
                   { index: 2, kind: "StaticText", label: "₹499", frame: { x: 10, y: 10, w: 60, h: 30 } });
assert.equal(riskOf({ type: "tap", index: 2 }, pay), "Tap Pay");
// Long labels are content, not controls: a mail preview that says "confirm" is not a Confirm button.
const mail = screen(el(1, "Cell", "Please confirm your booking for Friday at the hotel"));
assert.equal(riskOf({ type: "tap", index: 1 }, mail), null);
assert.equal(riskOf({ type: "tap", index: 1 }, screen(el(1, "Button", "Delete Photo"))), "Tap Delete Photo");
assert.equal(riskOf({ type: "tap", index: 1 }, screen(el(1, "Button", "Payments"))), null); // whole words only

console.log("agent self-test: all checks passed");
