// A fake iPhone (Home, Calculator, Messages): reports its screen as a numbered element
// list and runs agent actions, the way the on-phone runner will.
const W = 390, H = 844;
const box = (x, y, w = 80, h = 80) => ({ x, y, w, h });

export class FakeIPhone {
    app = "Home"; thread = null; focused = false; draft = "";
    display = "0"; pending = null; operator = null; fresh = true;
    sent = []; spoken = [];

    observe() {
        const els = [];
        const add = (kind, label, frame, onTap) => els.push({ index: els.length + 1, kind, label, frame, onTap });
        if (this.app === "Home") {
            ["Calculator", "Messages", "Maps", "Settings"].forEach((name, i) =>
                add("Icon", name, box(20 + i * 90, 100), () => this.open(name)));
        } else if (this.app === "Calculator") {
            add("StaticText", `Result ${this.display}`, box(20, 200, 350, 90));
            const keys = [["AC", "±", "%", "÷"], ["7", "8", "9", "×"], ["4", "5", "6", "−"], ["1", "2", "3", "+"], ["0", ".", "="]];
            keys.forEach((row, r) => row.forEach((k, c) => add("Button", k, box(20 + c * 90, 330 + r * 90), () => this.calc(k))));
        } else if (this.app === "Messages" && !this.thread) {
            add("StaticText", "Messages", box(20, 60, 200, 40));
            ["Ravi", "Mom", "Aditi"].forEach((name, i) => add("Cell", name, box(0, 120 + i * 70, 390, 70), () => { this.thread = name; }));
        } else if (this.app === "Messages") {
            add("Button", "Back", box(10, 50, 60, 40), () => { this.thread = null; this.focused = false; });
            add("StaticText", this.thread, box(150, 50, 100, 40));
            add("TextField", this.draft ? `iMessage ${this.draft}` : "iMessage", box(20, 760, 300, 44), () => { this.focused = true; });
            if (this.draft) add("Button", "Send", box(330, 760, 44, 44), () => {
                this.sent.push({ to: this.thread, text: this.draft }); this.draft = "";
            });
        }
        return {
            width: W, height: H, app: this.app, keyboardVisible: this.focused,
            elements: els,
        };
    }

    open(name) {
        if (!["Calculator", "Messages", "Maps", "Settings"].includes(name)) return `failed: no app named ${name}`;
        this.app = name; this.thread = null; this.focused = false;
        return "ok";
    }

    calc(k) {
        const ops = { "+": (a, b) => a + b, "−": (a, b) => a - b, "×": (a, b) => a * b, "÷": (a, b) => a / b };
        if (/^[0-9.]$/.test(k)) { this.display = this.fresh || this.display === "0" ? k : this.display + k; this.fresh = false; }
        else if (k === "AC") { this.display = "0"; this.pending = null; this.operator = null; this.fresh = true; }
        else if (ops[k]) { this.pending = Number(this.display); this.operator = ops[k]; this.fresh = true; }
        else if (k === "=" && this.operator) { this.display = String(this.operator(this.pending, Number(this.display))); this.operator = null; this.fresh = true; }
    }

    run(action, screen) {
        switch (action.type) {
            case "tap": {
                const el = screen.elements.find((e) => e.index === action.index);
                if (!el) return { outcome: `failed: no element ${action.index}` };
                el.onTap?.();
                return { outcome: "ok", target: el.label };
            }
            case "type":
                if (!this.focused) return { outcome: "failed: no focused field" };
                this.draft += action.text;
                return { outcome: "ok" };
            case "open": return { outcome: this.open(action.app) };
            case "home": this.app = "Home"; this.thread = null; this.focused = false; return { outcome: "ok" };
            case "say": case "ask": this.spoken.push(action.text); return { outcome: "ok" };
            case "plan": case "note": case "paste": case "open_url": case "long_press": return { outcome: "ok" };
            case "enter":
                if (!this.focused) return { outcome: "failed: no keyboard" };
                if (this.thread && this.draft) { this.sent.push({ to: this.thread, text: this.draft }); this.draft = ""; } // Return sends, like most chat apps
                return { outcome: "ok" };
            default: return { outcome: "ok" }; // swipe, wait, confirm: nothing to do on these screens
        }
    }
}
