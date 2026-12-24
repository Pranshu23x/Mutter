// The real iOS Simulator (Apple's runtime under x86sim in WSL), behind the same
// observe()/run() interface as FakeIPhone, so the agent loop doesn't change.
// x86sim reads the screen as text: `@e17 button "General" id=... (201,319)`; refs are stable.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const DISTRO = process.env.X86SIM_DISTRO || "x86sim";
const BIN = process.env.X86SIM_BIN || "/home/demo/x86sim.AppImage";
const PHONE = process.env.X86SIM_PHONE || "demo";
const SCALE = 3; // CLI `tap X Y` / `swipe` take device pixels; snapshots are points (3x iPhones)

const BUNDLES = {
    settings: "com.apple.Preferences", safari: "com.apple.mobilesafari", maps: "com.apple.Maps",
    photos: "com.apple.mobileslideshow", calendar: "com.apple.mobilecal", contacts: "com.apple.MobileAddressBook",
    reminders: "com.apple.reminders", files: "com.apple.DocumentsApp", messages: "com.apple.MobileSMS",
    health: "com.apple.Health", wallet: "com.apple.Passbook", news: "com.apple.news", shortcuts: "com.apple.shortcuts",
};
const KIND = {
    button: "Button", cell: "Cell", icon: "Icon", textfield: "TextField", searchfield: "SearchField",
    securetextfield: "SecureTextField", textview: "TextView", switch: "Switch", toggle: "Switch", key: "Key",
    link: "Link", tab: "Tab", text: "StaticText", statictext: "StaticText", heading: "StaticText", image: "Image",
};

export async function x86sim(...args) {
    const { stdout } = await exec("wsl.exe", ["-d", DISTRO, "-u", "demo", "--", BIN, "--phone", PHONE, ...args],
        { timeout: 60_000, maxBuffer: 8 << 20, windowsHide: true });
    return stdout;
}

// `@e17 button "General" value="On" id=x [selected] (201,319)` -> element
const LINE = /^@e(\d+)\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)\((-?\d+),(-?\d+)\)\s*$/; // label is optional
export function parseSnapshot(text) {
    const lines = text.split(/\r?\n/);
    const head = lines.find((l) => l.startsWith("device ")) || "";
    const [, w = "402", h = "874"] = head.match(/(\d+)x(\d+) pt/) || [];
    const app = (head.match(/front (\S+)/) || [])[1] || "SpringBoard";
    const elements = [];
    for (const l of lines) {
        const m = l.trim().match(LINE);
        if (!m) continue;
        const [, ref, role, label = "", rest, x, y] = m;
        const value = (rest.match(/value="((?:[^"\\]|\\.)*)"/) || [])[1];
        elements.push({
            index: Number(ref), kind: KIND[role.toLowerCase()] || role, label: [label, value].filter(Boolean).join(" "),
            frame: { x: Number(x), y: Number(y), w: 0, h: 0 }, // x86sim gives the touch point, not the box
        });
    }
    return { width: Number(w), height: Number(h), app, keyboardVisible: elements.some((e) => e.kind === "Key"), elements };
}

export class X86SimPhone {
    real = true; sent = []; spoken = [];

    async observe() { return parseSnapshot(await x86sim("snapshot")); }

    async run(action, screen) {
        const el = action.index ? screen.elements.find((e) => e.index === action.index) : null;
        try {
            switch (action.type) {
                case "tap":
                    if (!el) return { outcome: `failed: no element ${action.index}` };
                    await x86sim("tap", `@e${action.index}`);
                    return { outcome: "ok", target: el.label };
                case "tap_xy": await x86sim("tap", String(action.x * SCALE), String(action.y * SCALE)); return { outcome: "ok" };
                case "type": await x86sim("type", action.text); return { outcome: "ok" };
                case "enter": await x86sim("type", "\n"); return { outcome: "ok" };
                case "swipe": {
                    const cx = (screen.width / 2) * SCALE, top = screen.height * 0.25 * SCALE, bottom = screen.height * 0.7 * SCALE;
                    const [y1, y2] = action.direction === "down" ? [top, bottom] : [bottom, top]; // "up" = scroll content up
                    await x86sim("swipe", String(cx), String(y1), String(cx), String(y2), "300");
                    return { outcome: "ok" };
                }
                case "home": await x86sim("home"); return { outcome: "ok" };
                case "open": {
                    const id = BUNDLES[action.app.toLowerCase().trim()];
                    if (!id) return { outcome: `failed: unknown app ${action.app}, open it from the home screen` };
                    await x86sim("app", id);
                    return { outcome: "ok" };
                }
                case "say": case "ask": this.spoken.push(action.text); return { outcome: "ok" };
                case "plan": case "note": case "paste": case "open_url": case "long_press": return { outcome: "ok" };
                case "wait": await new Promise((r) => setTimeout(r, Math.min(action.seconds || 1, 10) * 1000)); return { outcome: "ok" };
                default: return { outcome: "ok" };
            }
        } catch (err) {
            return { outcome: `failed: ${(err.stderr || err.message || "").toString().trim().split("\n").pop()}` };
        }
    }

    async screenshot(file) { await x86sim("screenshot", file, String(SCALE)); }
}
