// Port of Stardive's model presets (Core/ActionModels/Presets.swift) and SessionController.makeModel
// (Apache-2.0): each model falls back to the next when it fails before its first action
// (FallbackActionModel); unlike Stardive, an empty answer goes straight to the next. Stardive calls
// OpenRouter with keys kept on the phone; here every model is reached through the mutter-agent
// server's chat-completions endpoint, which holds the keys, and the list comes from its config so it
// can change without an app update.
package com.rewine.mutter.agent.stardive

import org.json.JSONArray
import org.json.JSONObject

object Presets {
    /** Used when the server's config can't be read: Stardive's presets (DeepSeek V4.1 Flash, then GPT-6.1 Terra, via OpenRouter), then Groq's Qwen. */
    private val defaults = JSONArray()
        .put(JSONObject().put("model", "deepseek/deepseek-v4.1-flash-1214").put("name", "deepseek-v4.1-flash").put("screenshot", true).put("timeout", 5)
            .put("extraBody", JSONObject().put("max_tokens", 2000).put("usage", JSONObject().put("include", true)).put("reasoning", JSONObject().put("max_tokens", 250))
                .put("provider", JSONObject().put("order", JSONArray().put("modal/fast").put("fireworks/ultrafast").put("particle-ai/us/fast")).put("allow_fallbacks", false))))
        .put(JSONObject().put("model", "qwen/qwen3.8-27b").put("screenshot", true).put("timeout", 10)
            .put("extraBody", JSONObject().put("max_tokens", 400).put("reasoning_effort", "none")))

    /** The model chain for `server`, signed in with the user's `token`. */
    fun model(config: JSONObject?, server: String, token: String, taskId: () -> String?): ActionModel {
        val list = config?.optJSONArray("models")?.takeIf { it.length() > 0 } ?: defaults
        val models = (0 until list.length()).map { i ->
            val m = list.getJSONObject(i)
            ChatCompletionsActionModel(ChatCompletionsActionModel.Configuration(
                endpoint = "$server/v1/chat/completions",
                apiKey = token,
                model = m.getString("model"),
                name = m.optString("name", m.getString("model")),
                extraBody = m.optJSONObject("extraBody") ?: JSONObject(),
                timeout = m.optDouble("timeout", 30.0),
                sendsScreenshot = m.optBoolean("screenshot", true),
                coordinates = if (m.optString("coordinates") == "normalized1000") ModelCoordinates.normalized1000 else ModelCoordinates.points,
                taskId = taskId,
            ))
        }
        // Each later model is the fallback of the ones before. (Stardive asks the primary twice when it answers with
        // nothing; here the next model is asked at once, which is faster.)
        var chain: ActionModel = models.last()
        for (m in models.dropLast(1).reversed()) chain = FallbackActionModel(m, chain)
        return if (models.size == 1) RetryingActionModel(models.first()) else chain
    }
}
