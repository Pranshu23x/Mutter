// Action lines: the model replies with plain text, one action per line, and the phone
// runs each one. Same vocabulary as Stardive (github.com/DanielOu1208/stardive, Apache-2.0).
//
//   tap <n> | tap_xy <x> <y> | type "<text>" | enter | swipe <up|down|left|right> | home | back
//   open "<app>" | wait <s> | confirm "<what>" | say "<text>" | ask "<question>" | done "<few words>"
//   plan "<parts>" | note "<fact>" | paste | long_press <n> | open_url "<link>"

const unquote = (s) => s.replace(/\\"/g, '"').replace(/\\n/g, "\n");

// A quoted argument ends at the last quote before the end of the line or before the next action, so
// `say "hi" done "greeted"` on one line is two actions, and quotes inside a message survive.
const NEXT = String.raw`(?=\s*$|\s+(?:tap_xy|tap|type|enter|swipe|home|back|open_url|open|wait|confirm|say|ask|done|plan|note|paste|long_press)\b)`;
const Q = String.raw`"(.*?)"` + NEXT;

const PATTERNS = [
    [/^tap_xy (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/, (m) => ({ type: "tap_xy", x: Number(m[1]), y: Number(m[2]) })],
    [/^tap (\d+)/, (m) => ({ type: "tap", index: Number(m[1]) })],
    [/^long_press (\d+)/, (m) => ({ type: "long_press", index: Number(m[1]) })],
    [new RegExp("^open_url " + Q), (m) => ({ type: "open_url", url: unquote(m[1]) })],
    [new RegExp("^type " + Q), (m) => ({ type: "type", text: unquote(m[1]) })],
    [/^enter\b/, () => ({ type: "enter" })],
    [/^swipe (up|down|left|right)/, (m) => ({ type: "swipe", direction: m[1] })],
    [/^home\b/, () => ({ type: "home" })],
    [/^back\b/, () => ({ type: "back" })],
    [/^paste\b/, () => ({ type: "paste" })],
    [new RegExp("^open " + Q), (m) => ({ type: "open", app: unquote(m[1]) })],
    [/^wait(?: (\d+(?:\.\d+)?))?\b/, (m) => ({ type: "wait", seconds: Math.min(Number(m[1] || 0), 10) })],
    [new RegExp("^confirm " + Q), (m) => ({ type: "confirm", what: unquote(m[1]) })],
    [new RegExp("^say " + Q), (m) => ({ type: "say", text: unquote(m[1]) })],
    [new RegExp("^ask " + Q), (m) => ({ type: "ask", text: unquote(m[1]) })],
    [new RegExp("^plan " + Q), (m) => ({ type: "plan", text: unquote(m[1]) })],
    [new RegExp("^note " + Q), (m) => ({ type: "note", text: unquote(m[1]) })],
    [new RegExp("^done(?: " + Q + ")?"), (m) => ({ type: "done", summary: unquote(m[1] || "") })],
];

/** The actions on one line (usually one; models sometimes chain them), or [] for chatter. */
export function parseLine(line) {
    let rest = line.trim().replace(/^`+|`+$/g, "").replace(/^(?:[-*]|\d+[.)])\s+/, "").trim();
    const out = [];
    while (rest) {
        const hit = PATTERNS.map(([p, build]) => [rest.match(p), build]).find(([m]) => m);
        if (!hit) break; // trailing chatter: keep what was parsed
        out.push(hit[1](hit[0]));
        rest = rest.slice(hit[0][0].length).trim();
    }
    return out;
}

/** One action from one line, or null (kept for callers that want a single action). */
export function parseActionLine(line) {
    const [first] = parseLine(line);
    return first ?? null;
}

export function parseActions(text) {
    return text.split(/\r?\n/).flatMap(parseLine);
}

/** Back to the line form, for the "steps already taken" history sent to the model. */
export function formatAction(a) {
    const q = (s) => `"${String(s).replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
    switch (a.type) {
        case "tap": return `tap ${a.index}`;
        case "long_press": return `long_press ${a.index}`;
        case "open_url": return `open_url ${q(a.url)}`;
        case "tap_xy": return `tap_xy ${Math.round(a.x)} ${Math.round(a.y)}`;
        case "type": return `type ${q(a.text)}`;
        case "swipe": return `swipe ${a.direction}`;
        case "open": return `open ${q(a.app)}`;
        case "wait": return `wait ${a.seconds}`;
        case "confirm": return `confirm ${q(a.what)}`;
        case "say": return `say ${q(a.text)}`;
        case "ask": return `ask ${q(a.text)}`;
        case "plan": return `plan ${q(a.text)}`;
        case "note": return `note ${q(a.text)}`;
        case "done": return `done ${q(a.summary)}`;
        default: return a.type; // enter, home, back, paste
    }
}
