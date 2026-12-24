// The deterministic check, outside the model, for actions that send, post, pay, buy or delete.
// The phone runs a cancellable 3-second countdown before any action flagged here, whether or
// not the model asked with `confirm`. Port of Stardive's RiskGate.swift
// (github.com/DanielOu1208/stardive, Apache-2.0).
//
// Never risky: keys (Calculator's "Delete" erases a digit), text fields (tapping "Message"
// only focuses it) and switches. A label longer than 6 words is content (a mail preview
// that says "confirm"), so only its identifier counts. `enter` is risky when the screen
// looks like a place where Return commits something (a Send button, a message box).

const LONGEST_CONTROL_NAME = 6;

const COMMITTING = [
    ["send"], ["resend"], ["post"], ["repost"], ["reply"], ["tweet"], ["retweet"], ["publish"], ["submit"],
    ["call"], ["dial"], ["video", "call"], // placing a call reaches another person too
    ["pay"], ["buy"], ["purchase"], ["subscribe"], ["donate"], ["checkout"], ["transfer"], ["confirm"],
    ["place", "order"], ["order", "now"], ["complete", "order"],
];
const DELETING = [["delete"], ["remove"], ["erase"], ["trash"]];
const MESSAGING = [["message"], ["imessage"], ["reply"], ["comment"], ["chat"], ["send"], ["post"], ["tweet"]];

const isKey = (e) => /key/i.test(e.kind);
const isTextInput = (e) => /text ?field|search ?field|text ?view|secure/i.test(e.kind);
const isToggle = (e) => /switch|toggle/i.test(e.kind);
const neverRisky = (e) => isKey(e) || isTextInput(e) || isToggle(e);

/** "sendButton" -> ["send", "button"]; "Place Order" -> ["place", "order"]. */
export function words(text = "") {
    return text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}

const mentions = (ws, phrases) =>
    phrases.some((p) => ws.some((_, i) => p.every((word, j) => ws[i + j] === word)));

function names(e) {
    const label = words(e.label);
    const labelIsAName = label.length <= LONGEST_CONTROL_NAME || isTextInput(e);
    return [labelIsAName ? label : [], words(e.identifier)];
}

const contains = (e, x, y) =>
    e.frame && x >= e.frame.x && x <= e.frame.x + e.frame.w && y >= e.frame.y && y <= e.frame.y + e.frame.h;

/** What is about to happen when `action` needs a countdown, otherwise null. */
export function riskOf(action, observation) {
    const elements = observation?.elements || [];
    if (action.type === "tap" || action.type === "tap_xy" || action.type === "long_press") {
        const target = action.type !== "tap_xy" ? elements.find((e) => e.index === action.index) : null;
        if (target && neverRisky(target)) return null;
        // A tap on the price text inside a "Pay" button presses the button: judge everything under the point.
        const point = target?.frame
            ? { x: target.frame.x + target.frame.w / 2, y: target.frame.y + target.frame.h / 2 }
            : action.type === "tap_xy" ? { x: action.x, y: action.y } : null;
        const candidates = point ? elements.filter((e) => contains(e, point.x, point.y)) : [];
        if (target && !candidates.includes(target)) candidates.unshift(target);
        const risky = candidates.find(
            (e) => !neverRisky(e) && names(e).some((n) => mentions(n, COMMITTING) || mentions(n, DELETING)),
        );
        if (!risky && action.type === "tap_xy" && elements.length === 0) return "Tap a point on a screen that could not be read";
        return risky ? `Tap ${risky.label || risky.identifier}` : null;
    }
    if (action.type === "enter") {
        const commits = elements.some((e) =>
            !isToggle(e) && names(e).some((n) => mentions(n, isTextInput(e) ? MESSAGING : COMMITTING)),
        );
        return commits ? "Send with the Return key" : null;
    }
    return null;
}
