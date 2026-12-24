import supabase from "./supabase.js";

export async function getTodayUsage(userId) {
    const today = new Date().toISOString().split('T')[0];
    //We need to query by today's date. toISOString() gives 2026-08-01T14:30:00.000Z, splitting at T and taking first part gives 2026-08-01.

    const {data}= await supabase
                  .from ('word_usage')
                  .select('word_count')
                  .eq('user_id' , userId)
                  .eq('date', today)
                  .single()
    return data?.word_count||0;
}

export async function updateTodayUsage(userID , words) {
    const today= new Date().toISOString().split('T')[0];
    // Two dictations can finish at the same moment. Each write only goes through if the count is
    // still the one we read (and the table allows one row per user per day), so if the other
    // dictation got there first we read again and add on top of it: no words are lost.
    for (let attempt = 0; attempt < 5; attempt++) {
        const {data: existing}=await supabase
                     .from ('word_usage')
                     .select ('word_count')
                     .eq('user_id' , userID)
                     .eq('date', today)
                     .single()

        if(existing){
            const {data: updated} = await supabase
                .from('word_usage')
                .update({word_count: existing.word_count+words})
                .eq('user_id' , userID)
                .eq('date' , today)
                .eq('word_count', existing.word_count) // unchanged since we read it
                .select('word_count')
            if (updated?.length) return;
        }
        else{
            const {error} = await supabase
                 .from ('word_usage')
                 .insert({user_id: userID, date: today, word_count: words})
            if (!error) return; // a duplicate-row error means the other dictation created today's row first
        }
    }
    console.error(`Word usage update gave up after 5 tries (user ${userID}, ${words} words)`);
}