// A fake iPhone (Home, Calculator, Messages) driven by the real agent model, end to end.
// It plays the part the on-phone runner will: report the screen as a numbered element
// list, run the actions, report the new screen. No phone, no Mac needed.
// Run: node scripts/agent-sim.mjs            (uses GROQ_API_KEY from .env)
import "dotenv/config";
import { agentStep } from "../agent/step.js";
import { formatAction } from "../agent/actions.js";
import { FakeIPhone } from "../agent/fakeIPhone.js";

const screenKey = (p) => `${p.app}/${p.thread}`;

async function runTask(instruction, check) {
    const phone = new FakeIPhone();
    const history = [];
    const t0 = Date.now();
    let modelMs = 0;
    console.log(`\n▶ "${instruction}"`);
    for (let turn = 1; turn <= 8; turn++) {
        const screen = phone.observe();
        const tm = Date.now();
        const { actions } = await agentStep({ instruction, history, observation: screen });
        modelMs += Date.now() - tm;
        if (!actions.length) { console.log("  (model returned no actions)"); break; }
        const before = screenKey(phone);
        let finished = false;
        for (const [i, action] of actions.entries()) {
            if (action.risk) console.log(`  ⚠ countdown 3s: ${action.risk} (auto-continue in the simulator)`);
            if (action.type === "done") { console.log(`  ✓ done: ${action.summary}`); finished = true; break; }
            const { outcome, target } = phone.run(action, screen);
            history.push({ action, target, outcome });
            console.log(`  ${formatAction(action)}${target ? ` (${target})` : ""} -> ${outcome}`);
            // Indexes refer to the screen the model saw: once it changes, look again.
            if (screenKey(phone) !== before && i < actions.length - 1) break;
        }
        if (finished) break;
    }
    const verdict = check(phone);
    console.log(`  ${verdict.ok ? "PASS" : "FAIL"}: ${verdict.detail}  [${Date.now() - t0} ms total, ${modelMs} ms in the model]`);
    return verdict.ok;
}

const results = [
    await runTask("open the calculator and multiply twelve by twelve",
        (p) => ({ ok: p.display === "144", detail: `display shows ${p.display}` })),
    await runTask("text Ravi that I'll be late",
        (p) => ({ ok: p.sent.some((m) => m.to === "Ravi" && /late/i.test(m.text)), detail: `sent ${JSON.stringify(p.sent)}` })),
    await runTask("open messages and tell me who I have chats with",
        (p) => ({ ok: p.spoken.some((s) => /ravi/i.test(s) && /mom/i.test(s)), detail: `said ${JSON.stringify(p.spoken)}` })),
];
console.log(`\n${results.filter(Boolean).length}/${results.length} tasks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
