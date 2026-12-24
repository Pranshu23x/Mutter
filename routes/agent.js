import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { agentStep } from "../agent/step.js";

const router = Router();

// POST /api/agent/step — body: { instruction, unfinished?, history?, observation }
// observation: { width, height, app?, keyboardVisible?, elements: [{ index, kind, label, identifier?, frame: {x,y,w,h} }] }
// reply: { actions: [{ type, ..., risk: string|null }] } — the phone counts down 3 s before any action with a risk.
router.post("/step", authenticate, async (req, res) => {
    const { instruction, unfinished, history, observation, conversation } = req.body || {};
    if (typeof instruction !== "string" || !instruction.trim() || !Array.isArray(observation?.elements)) {
        return res.status(400).json({ error: "instruction and observation.elements are required" });
    }
    if (observation.elements.length > 400 || (history?.length || 0) > 100) {
        return res.status(413).json({ error: "Screen or history too large" });
    }
    try {
        const { actions } = await agentStep({ instruction, unfinished: !!unfinished, history: history || [], observation, conversation: typeof conversation === "string" ? conversation : "" });
        res.json({ actions });
    } catch (error) {
        console.error("[agent] step failed:", error.message);
        res.status(502).json({ error: "Agent model unavailable" });
    }
});

export default router;
