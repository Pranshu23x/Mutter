import { Router } from "express";
import {authenticate} from "../middleware/auth.js";
import supabase from "../db/supabase.js";
const router= Router();

router.post('/' , authenticate, async(req, res)=>{
    const {original_text, translated_text, persona , language_code}= req.body;

    if (!original_text || !translated_text) {
        return res.status(400).json({ error: "original_text and translated_text required" });
    }

    const {data, error}= await supabase.from("translations").insert({
        user_id: req.user.id,
        original_text,
        translated_text,
        persona: persona|| "Other",
        language_code: language_code|| "hi-IN"
    }).select();

    if(error) return res.status(500).json({error: error.message})

    res.status(201).json(data[0]);

})

//get api/translations --list user translations

// ?limit= (default 50, max 500) and ?before=<ISO time> page back through older rows,
// so the app can bring every older dictation into its on-phone history.
router.get('/' , authenticate, async(req, res)=>{
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    let query = supabase.from("translations").select("*").eq("user_id" , req.user.id).order("created_at" , {ascending: false}).limit(limit);
    if (typeof req.query.before === "string" && !Number.isNaN(Date.parse(req.query.before))) {
        query = query.lt("created_at", new Date(req.query.before).toISOString());
    }
    const {data, error}= await query;

    if(error) return res.status(500).json({error: error.message})
    res.json(data);
})

// Short-lived link to the recording saved with one of your dictations, so the app can
// play it or send it again (retry) even if the phone never kept a copy.
router.get("/:id/audio" , authenticate, async(req, res)=>{
    const {data: row, error}= await supabase.from("translations").select("audio_url").eq("id", req.params.id).eq("user_id", req.user.id).maybeSingle();
    if(error) return res.status(500).json({error: error.message});
    if(!row?.audio_url) return res.status(404).json({error: "No recording saved for this dictation"});
    const {data: signed, error: signError}= await supabase.storage.from("audio-recordings").createSignedUrl(row.audio_url, 600);
    if(signError || !signed?.signedUrl) return res.status(500).json({error: signError?.message || "Could not open the recording"});
    res.json({ url: signed.signedUrl });
})


//delete a translation

router.delete("/:id" , authenticate, async(req, res)=>{
    const {id}=req.params;
    const {error}= await supabase.from("translations").delete().eq("id" , id).eq("user_id", req.user.id);

    if(error) return res.status(500).json({error: error.message});
    res.json({message: "Deleted"})
})

export default router;