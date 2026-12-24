// The phone's eyes and hands on Android. Ports Stardive's Core/RunnerClient (Apache-2.0):
// RunnerClient+PhoneControl.swift (how each action reaches the phone) and ElementList.swift (which
// elements a model is shown). Stardive's iOS runner (iCTRL) is replaced by an AccessibilityService;
// points are dp, the Android counterpart of iOS points.
package com.rewine.mutter.agent.stardive

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.view.Display
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

class PhoneError(message: String) : Exception(message)

/**
 * `coverScreen(false)` hides the agent's own overlay for the moment of a touch: apps that protect sensitive
 * screens (Contacts, permissions) ignore touches while another app's window is drawn over them.
 */
class AndroidPhone(
    private val service: AccessibilityService,
    private val coverScreen: (Boolean) -> Unit = {},
    /** Moves the on-screen cursor to a point in pixels before it is touched, so the user sees where the agent acts. */
    private val pointAt: (Float, Float) -> Unit = { _, _ -> },
    /** Android addition: a short caption for the step about to happen ("Tapping “Send”"), shown by the cursor. */
    private val narrate: (String) -> Unit = {},
) : PhoneControl {
    private val density get() = service.resources.displayMetrics.density.toDouble()
    private var lastShotAt = 0L
    /** The last tap, in pixels, and when: typing right after a tap goes into the field under it, not the old focus. */
    private var lastTap: Triple<Float, Float, Long>? = null

    // MARK: - Observe

    /**
     * Reads the screen: the visible element tree of the window in front and, when `includeImage`, a
     * JPEG at one pixel per point. Elements are chosen, labelled and numbered as `ElementList` describes.
     */
    override suspend fun observe(includeImage: Boolean): Observation = withContext(Dispatchers.Main) {
        val sentAt = System.currentTimeMillis()
        val metrics = service.resources.displayMetrics
        val screen = Frame(0.0, 0.0, metrics.widthPixels / density, metrics.heightPixels / density)
        // Android caches the tree and isn't told when a window merely slides (opening or switching apps), so a
        // cached read can keep mid-animation positions after the animation ends. Fresh positions every look.
        if (android.os.Build.VERSION.SDK_INT >= 34) service.clearCache()
        var root = service.rootInActiveWindow ?: topAppWindow()
        // Right after an app opens there is briefly no window to read.
        var tries = 0
        while (root == null && tries++ < 12) { delay(250); root = service.rootInActiveWindow ?: topAppWindow() }
        val nodes = ArrayList<PageNode>()
        root?.let { walk(it, 0, nodes) }
        val jpeg = if (includeImage) screenshot() else null
        Observation(
            jpeg = jpeg, width = screen.width, height = screen.height,
            elements = ElementList.elements(nodes, screen),
            appBundleID = root?.packageName?.toString() ?: "",
            keyboardVisible = service.windows.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD },
            capturedAt = sentAt,
        )
    }

    private fun topAppWindow(): AccessibilityNodeInfo? =
        service.windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }?.root

    /** The tree in order, with depth, as Stardive's PageSource gives it: kind, label, value, id, frame in points. */
    private fun walk(node: AccessibilityNodeInfo, depth: Int, out: MutableList<PageNode>) {
        if (!node.isVisibleToUser) return
        val r = Rect().also { node.getBoundsInScreen(it) }
        val editable = node.isEditable
        val text = node.text?.toString() ?: ""
        val desc = node.contentDescription?.toString() ?: ""
        val hint = node.hintText?.toString() ?: ""
        val label: String
        val value: String
        when {
            editable -> { label = desc.ifEmpty { hint }; value = if (text == hint) "" else text }
            // iOS gives a switch its row's name ("Dark theme"); Android leaves the widget unnamed, so name it from its row.
            node.isCheckable -> { label = desc.ifEmpty { text }.ifEmpty { rowText(node) }; value = if (node.isChecked) "1" else "0" }
            // An iOS cell or button carries its own text as its label; an Android row often leaves it on a child
            // text view. Give an unlabelled tappable element its children's text, as iOS would.
            else -> { label = desc.ifEmpty { text }.ifEmpty { if (node.isClickable) childText(node) else "" }; value = "" }
        }
        out.add(PageNode(depth, kind(node), label, value, node.viewIdResourceName?.substringAfter(":id/") ?: "",
            Frame(r.left / density, r.top / density, r.width() / density, r.height() / density)))
        for (i in 0 until node.childCount) node.getChild(i)?.let { walk(it, depth + 1, out) }
    }

    /**
     * A keypad key, as iOS reports one (kind "Key"): a button whose name is a digit or two ("7", "00") or
     * one symbol ("+", "=", "⌫"). Stardive treats key taps as leaving the screen as it was, sends a run
     * of them in one go, and fills in keys a keypad grid left out.
     */
    private fun isKey(n: AccessibilityNodeInfo): Boolean {
        if (!n.isClickable) return false
        val name = (n.text ?: n.contentDescription)?.toString()?.trim() ?: return false
        return name.matches(Regex("""\d{1,2}""")) || (name.length == 1 && !name[0].isLetter())
    }

    /** The text of a node's descendants, joined, for a tappable element that has none of its own. */
    private fun childText(node: AccessibilityNodeInfo): String {
        val parts = ArrayList<String>()
        fun collect(n: AccessibilityNodeInfo) {
            if (parts.size >= 4) return
            for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                if (!c.isVisibleToUser) continue
                (c.contentDescription ?: c.text)?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { parts.add(it) }
                collect(c)
            }
        }
        collect(node)
        return parts.distinct().joinToString(", ").take(120)
    }

    /** The first text in the switch's row (its parent, or the parent's parent), as iOS would label the switch. */
    private fun rowText(node: AccessibilityNodeInfo): String {
        fun firstText(n: AccessibilityNodeInfo, skip: AccessibilityNodeInfo): String? {
            if (n == skip) return null
            (n.contentDescription ?: n.text)?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            for (i in 0 until n.childCount) n.getChild(i)?.let { c -> firstText(c, skip)?.let { return it } }
            return null
        }
        return listOfNotNull(node.parent, node.parent?.parent).firstNotNullOfOrNull { firstText(it, node) } ?: ""
    }

    /** Android view classes mapped to Stardive's element kinds. Containers that aren't controls are "Other" and not listed. */
    private fun kind(n: AccessibilityNodeInfo): String {
        val cls = n.className?.toString()?.substringAfterLast('.') ?: ""
        return when {
            n.isEditable -> if (n.isPassword) "SecureTextField" else "TextField"
            cls.contains("Switch") || cls.contains("ToggleButton") -> "Switch"
            cls.contains("CheckBox") -> "CheckBox"
            cls.contains("RadioButton") -> "RadioButton"
            cls.contains("SeekBar") -> "Slider"
            cls.contains("ProgressBar") -> "ProgressIndicator"
            cls == "TabView" || cls.endsWith("Tab") -> "Tab"
            n.isCheckable -> "Switch"
            isKey(n) -> "Key"
            cls.contains("Button") -> "Button"
            cls.contains("Image") -> if (n.isClickable) "Button" else "Image"
            cls.contains("TextView") || cls.contains("Text") -> if (n.isClickable) "Button" else "StaticText"
            n.isClickable -> "Cell"
            else -> "Other"
        }
    }

    /** A JPEG of the screen at one pixel per point (Stardive: scale 1, quality 0.5); null if Android refuses. */
    private suspend fun screenshot(): ByteArray? {
        // Android allows one screenshot about every 333 ms.
        val wait = 340 - (System.currentTimeMillis() - lastShotAt)
        if (wait > 0) delay(wait)
        lastShotAt = System.currentTimeMillis()
        // Android may drop a screenshot request without calling back (throttled, screen changing): never wait forever.
        val result = kotlinx.coroutines.withTimeoutOrNull(2500) { suspendCancellableCoroutine<AccessibilityService.ScreenshotResult?> { cont ->
            service.takeScreenshot(Display.DEFAULT_DISPLAY, service.mainExecutor, object : AccessibilityService.TakeScreenshotCallback {
                override fun onSuccess(r: AccessibilityService.ScreenshotResult) { if (cont.isActive) cont.resume(r) else r.hardwareBuffer.close() }
                override fun onFailure(code: Int) { if (cont.isActive) cont.resume(null) }
            })
        } } ?: return null
        return withContext(Dispatchers.Default) {
            try {
                val hw = Bitmap.wrapHardwareBuffer(result.hardwareBuffer, result.colorSpace) ?: return@withContext null
                val full = hw.copy(Bitmap.Config.ARGB_8888, false)
                val small = Bitmap.createScaledBitmap(full, (full.width / density).toInt(), (full.height / density).toInt(), true)
                ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 50, it) }.toByteArray()
            } finally {
                result.hardwareBuffer.close()
            }
        }
    }

    // MARK: - Perform

    /**
     * - `tap` taps the centre of the element's listed (on-screen) frame; `tap_xy` the point.
     * - `type` types into the focused field; `enter` sends its Return, Search or Send key.
     * - `swipe` up and down page through content (a screenful); up means the finger moves up, revealing
     *   what is below. Left and right swipe across the middle of the screen, over 60% of its width.
     * - `open` resolves the name to an installed app, preferring an exact name, and launches it, returning
     *   once it is in front; a locked phone opens nothing and throws.
     * - `wait` sleeps here, for at most a day.
     */
    override suspend fun perform(action: Action, decidedFrom: Observation) {
        withContext(Dispatchers.Main) { narrate(caption(action, decidedFrom)) }
        when (action) {
            is Action.Tap, is Action.TapPoint -> tap(listOf(point(action, decidedFrom)))
            is Action.Type -> type(action.text)
            Action.Enter -> enter()
            is Action.Swipe -> swipe(action.direction, decidedFrom)
            Action.Home -> global(AccessibilityService.GLOBAL_ACTION_HOME)
            Action.Back -> global(AccessibilityService.GLOBAL_ACTION_BACK)
            Action.Recents -> global(AccessibilityService.GLOBAL_ACTION_RECENTS)
            Action.Notifications -> global(AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS)
            Action.QuickSettings -> global(AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS)
            is Action.Open -> open(action.app)
            is Action.Wait -> if (action.seconds > 0) waitOrUntilChanged(minOf(action.seconds, 86_400.0))
            is Action.Confirm, is Action.Say, is Action.Ask, is Action.Done, Action.Ignore -> throw PhoneError("not a phone action: ${ActionLine.format(action)}")
        }
    }

    /**
     * Android addition: `wait` lasts its full time on a screen that stays the same (a pause the user asked for),
     * but ends as soon as a screen that was loading has changed and settled, which is what models wait for.
     */
    private suspend fun waitOrUntilChanged(seconds: Double) {
        val deadline = System.currentTimeMillis() + (seconds * 1000).toLong()
        val first = observe(includeImage = false).elements
        var previous = first
        while (System.currentTimeMillis() < deadline) {
            delay(minOf(100L, maxOf(0L, deadline - System.currentTimeMillis())))
            val now = observe(includeImage = false).elements
            if (now != first && now == previous && now.isNotEmpty()) return
            previous = now
        }
    }

    /** What the cursor says during a step: the step's status plus what it acts on. */
    private fun caption(action: Action, observation: Observation): String = when (action) {
        is Action.Tap -> observation.target(action)?.label?.takeIf { it.isNotBlank() }?.let { "Tapping “${short(it)}”" } ?: "Tapping"
        is Action.Type -> "Typing “${short(action.text)}”"
        else -> action.statusLabel
    }

    /** A long label ("Aman Verma, You: I'm running late…") cut to its first few words for the status pill. */
    private fun short(text: String): String {
        val first = text.substringBefore(",").trim()
        return if (first.length <= 26) first else first.take(24).trimEnd() + "…"
    }

    /** Sends all the taps as one gesture, in order (Stardive's `tap_points`: bare touches in one request). */
    override suspend fun performTaps(taps: List<Action>, decidedFrom: Observation) = tap(taps.map { point(it, decidedFrom) })

    private fun point(action: Action, observation: Observation): Pair<Double, Double> = when (action) {
        is Action.Tap -> observation.element(action.element)?.let { it.centerX to it.centerY }
            ?: throw PhoneError("there is no element ${action.element} (the screen listed ${observation.elements.size})")
        is Action.TapPoint -> action.x to action.y
        else -> throw PhoneError("not a tap: ${ActionLine.format(action)}")
    }

    private suspend fun tap(points: List<Pair<Double, Double>>) {
        if (points.isEmpty()) return
        points.last().let { (x, y) -> lastTap = Triple((x * density).toFloat(), (y * density).toFloat(), System.currentTimeMillis()) }
        points.first().let { (x, y) -> withContext(Dispatchers.Main) { pointAt((x * density).toFloat(), (y * density).toFloat()) } }
        delay(40) // the cursor jumps there first, so the user sees where the touch lands
        val gesture = GestureDescription.Builder()
        points.take(GestureDescription.getMaxStrokeCount()).forEachIndexed { i, (x, y) ->
            val path = Path().apply { moveTo((x * density).toFloat(), (y * density).toFloat()) }
            gesture.addStroke(GestureDescription.StrokeDescription(path, i * 90L, 40L))
        }
        dispatch(gesture.build(), (points.size.coerceAtMost(GestureDescription.getMaxStrokeCount()) - 1) * 90L + 40L)
        for (rest in points.drop(GestureDescription.getMaxStrokeCount()).chunked(GestureDescription.getMaxStrokeCount())) tap(rest)
    }

    private suspend fun swipe(direction: SwipeDirection, observation: Observation) {
        val metrics = service.resources.displayMetrics
        val w = metrics.widthPixels.toFloat(); val h = metrics.heightPixels.toFloat()
        val path = Path()
        when (direction) {
            SwipeDirection.up, SwipeDirection.down -> {
                // A screenful of the content above the keyboard, if one is up, so the swipe never lands on it.
                val keyboardTop = withContext(Dispatchers.Main) {
                    service.windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
                        ?.let { Rect().also { r -> it.getBoundsInScreen(r) }.top.toFloat() }
                } ?: h
                val top = h * 0.15f; val bottom = minOf(keyboardTop, h * 0.85f)
                // From just below the middle (where Recents' cards and most list content are) to near the top.
                val low = top + (bottom - top) * 0.62f; val high = top + (bottom - top) * 0.05f
                if (direction == SwipeDirection.up) { path.moveTo(w / 2, low); path.lineTo(w / 2, high) }
                else { path.moveTo(w / 2, high); path.lineTo(w / 2, low) }
            }
            SwipeDirection.left -> { path.moveTo(w * 0.8f, h / 2); path.lineTo(w * 0.2f, h / 2) }
            SwipeDirection.right -> { path.moveTo(w * 0.2f, h / 2); path.lineTo(w * 0.8f, h / 2) }
        }
        dispatch(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, 250)).build(), 250)
    }

    /**
     * Sends a gesture lasting `durationMs`. Android's "completed" callback can lag half a second behind a touch
     * that already landed (while the app it opened starts), so the wait ends shortly after the gesture itself;
     * only a gesture Android refused or cancelled fails. (Whether it did anything shows on the next look.)
     */
    private suspend fun dispatch(gesture: GestureDescription, durationMs: Long) = withContext(Dispatchers.Main) {
        coverScreen(false)
        delay(16) // one frame, so the overlay is gone before the touch
        val ok = try { kotlinx.coroutines.withTimeoutOrNull(durationMs + 60) { suspendCancellableCoroutine<Boolean> { cont ->
            val sent = service.dispatchGesture(gesture, object : AccessibilityService.GestureResultCallback() {
                override fun onCompleted(g: GestureDescription?) { if (cont.isActive) cont.resume(true) }
                override fun onCancelled(g: GestureDescription?) { if (cont.isActive) cont.resume(false) }
            }, null)
            if (!sent && cont.isActive) cont.resume(false)
        } } ?: true } finally { coverScreen(true) }
        if (!ok) throw PhoneError("the touch was not delivered")
    }

    private suspend fun global(action: Int) = withContext(Dispatchers.Main) {
        if (!service.performGlobalAction(action)) throw PhoneError("the phone refused the button press")
    }

    /** The clickable keys on screen, by their label ("0".."9", "00", symbols). */
    private fun keypad(): Map<String, AccessibilityNodeInfo> {
        val keys = HashMap<String, AccessibilityNodeInfo>()
        fun walkKeys(n: AccessibilityNodeInfo) {
            if (n.isClickable && n.isVisibleToUser) {
                val name = (n.text ?: n.contentDescription)?.toString()?.trim().orEmpty()
                if (name.matches(Regex("""\d{1,2}""")) || (name.length == 1 && !name[0].isLetter())) keys.putIfAbsent(name, n)
            }
            for (i in 0 until n.childCount) n.getChild(i)?.let { walkKeys(it) }
        }
        service.rootInActiveWindow?.let { walkKeys(it) }
        return keys
    }

    /** Presses the keys for `text`, preferring "00" for a pair of zeros; false if some character has no key. */
    private suspend fun pressKeys(text: String, keys: Map<String, AccessibilityNodeInfo>): Boolean {
        val wanted = text.filter { !it.isWhitespace() && it != ':' }
        val plan = ArrayList<AccessibilityNodeInfo>()
        var i = 0
        while (i < wanted.length) {
            val pair = if (i + 1 < wanted.length) wanted.substring(i, i + 2) else null
            if (pair == "00" && keys["00"] != null) { plan.add(keys.getValue("00")); i += 2; continue }
            plan.add(keys[wanted[i].toString()] ?: return false)
            i += 1
        }
        // Real touches on each key's centre: some keypads (Clock's timer) ignore an accessibility click.
        val points = plan.map { Rect().also { r -> it.getBoundsInScreen(r) } }.map { r -> r.exactCenterX() / density to r.exactCenterY() / density }
        withContext(Dispatchers.Default) { for (pt in points) { tap(listOf(pt)); delay(150) } }
        return true
    }

    /** The text field under a tap made in the last two seconds, if there is one. */
    private fun tappedField(): AccessibilityNodeInfo? {
        val (x, y, at) = lastTap ?: return null
        if (System.currentTimeMillis() - at > 2000) return null
        fun find(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
            val r = Rect().also { n.getBoundsInScreen(it) }
            if (!r.contains(x.toInt(), y.toInt())) return null
            if (n.isEditable) return n
            for (i in 0 until n.childCount) n.getChild(i)?.let { c -> find(c)?.let { return it } }
            return null
        }
        return service.rootInActiveWindow?.let { find(it) }
    }

    private fun firstEditable(): AccessibilityNodeInfo? {
        fun find(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
            if (n.isEditable && n.isVisibleToUser) return n
            for (i in 0 until n.childCount) n.getChild(i)?.let { c -> find(c)?.let { return it } }
            return null
        }
        return service.rootInActiveWindow?.let { find(it) }
    }

    private fun focusedField(): AccessibilityNodeInfo? =
        (listOfNotNull(service.rootInActiveWindow) + service.windows.mapNotNull { it.root })
            .firstNotNullOfOrNull { it.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { f -> f.isEditable } }

    /** Types `text` at the end of the focused field's contents (a field showing only its hint counts as empty). */
    private suspend fun type(text: String) = withContext(Dispatchers.Main) {
        // A keypad and no text field (a timer, a dialler, a calculator): press the keys that spell the text.
        if (focusedField() == null && firstEditable() == null) {
            val keys = keypad()
            if (keys.isNotEmpty() && pressKeys(text, keys)) return@withContext
        }
        // Nothing focused: select the visible text field first (one tap), as a person would before typing.
        val field = tappedField()?.also { it.performAction(AccessibilityNodeInfo.ACTION_FOCUS) } ?: focusedField() ?: firstEditable()?.also {
            it.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            it.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            delay(300)
        } ?: throw PhoneError("no text field on screen to type into")
        // An empty field reports its grey placeholder ("Message") as its text: that is not content to keep.
        val current = if (field.isShowingHintText) "" else field.text?.toString().orEmpty().takeIf { it != field.hintText?.toString() }.orEmpty()
        // A field whose text is selected (a time picker's hour after a tap) is replaced, as typing over a selection does.
        val selected = current.isNotEmpty() && field.textSelectionStart == 0 && field.textSelectionEnd == current.length
        if (!selected && setText(field, current + text) && field.refresh() && field.text?.toString() == current + text) return@withContext
        // Appending was refused or rewritten (a picker that holds two digits): replace the contents instead.
        if (!setText(field, text)) throw PhoneError("the field refused the text")
    }

    private fun setText(field: AccessibilityNodeInfo, value: String): Boolean =
        field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) })

    private suspend fun enter() = withContext(Dispatchers.Main) {
        val field = focusedField() ?: throw PhoneError("no text field has focus")
        val before = screenText()
        if (!field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)) throw PhoneError("the field has no Return key action")
        // Android addition: some apps (Google Messages) accept the Return action but do nothing with it. Report
        // that, so the model looks again instead of believing the message went out.
        // Returns as soon as the screen reacts; gives up after 700 ms.
        var waited = 0
        while (waited < 700 && screenText() == before) { delay(50); waited += 50 }
        if (screenText() == before) throw PhoneError("pressing Return changed nothing on screen; this field doesn't act on Return")
    }

    /** The text of every visible element on the screen in front, to tell whether an action changed anything. */
    private fun screenText(): String {
        val out = StringBuilder()
        fun collect(n: AccessibilityNodeInfo) {
            if (!n.isVisibleToUser || out.length > 20_000) return
            n.text?.let { out.append(it).append('|') }
            n.contentDescription?.let { out.append(it).append('|') }
            for (i in 0 until n.childCount) n.getChild(i)?.let { collect(it) }
        }
        (service.rootInActiveWindow ?: topAppWindow())?.let { collect(it) }
        return out.toString()
    }

    /** Opens the app and returns once it is in front (Stardive: resolve_app, then launch_app). */
    private suspend fun open(name: String) {
        val locked = (service.getSystemService(android.content.Context.KEYGUARD_SERVICE) as android.app.KeyguardManager).isKeyguardLocked
        if (locked) throw PhoneError("the phone is locked")
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        fun find(apps: List<Pair<android.content.pm.ResolveInfo, String>>) = apps.firstOrNull { it.second.equals(name, ignoreCase = true) }
            ?: apps.maxByOrNull { appScore(name, it.second, it.first.activityInfo.packageName) }?.takeIf { appScore(name, it.second, it.first.activityInfo.packageName) >= 60 }
        val match = find(launchable(fresh = false)) ?: find(launchable(fresh = true))
            ?: throw PhoneError("no installed app is called \"$name\"")
        val pkg = match.first.activityInfo.packageName
        withContext(Dispatchers.Main) {
            service.startActivity(Intent(launcher).setClassName(pkg, match.first.activityInfo.name)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
        }
        // In front and drawn: the app (or a screen it hands over to, as Settings does to its search) is the
        // active window, not the screen it was opened from, and has content.
        val from = withContext(Dispatchers.Main) { service.rootInActiveWindow?.packageName?.toString() }
        val deadline = System.currentTimeMillis() + 5000
        while (System.currentTimeMillis() < deadline) {
            val front = withContext(Dispatchers.Main) { service.rootInActiveWindow?.let { it.packageName?.toString() to it.childCount } }
            if (front != null && front.second > 0 && (front.first == pkg || (front.first != from && front.first != service.packageName))) return
            delay(100)
        }
    }

    private var apps: List<Pair<android.content.pm.ResolveInfo, String>> = emptyList()
    private var appsReadAt = 0L

    /** The launchable apps with their names. Reading every name is slow, so the list is kept for five minutes. */
    private fun launchable(fresh: Boolean): List<Pair<android.content.pm.ResolveInfo, String>> {
        val now = System.currentTimeMillis()
        if (fresh || apps.isEmpty() || now - appsReadAt > 300_000) {
            val pm = service.packageManager
            apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0).map { it to it.loadLabel(pm).toString() }
            appsReadAt = now
        }
        return apps
    }

    /** How well a spoken app name fits an installed app, 0..100 (the role of the runner's app search). */
    private fun appScore(wanted: String, label: String, pkg: String): Int {
        val norm = { t: String -> t.lowercase().filter { it.isLetterOrDigit() } }
        val w = norm(wanted); val l = norm(label)
        if (w.isEmpty() || l.isEmpty()) return 0
        return when {
            w == l -> 100
            (w.length >= 2 && l.startsWith(w)) || (l.length >= 3 && w.startsWith(l)) -> 85
            w.length >= 3 && l.length >= 3 && (l.contains(w) || w.contains(l)) -> 80
            w.length >= 4 && pkg.lowercase().contains(w) -> 70
            else -> 0
        }
    }
}

// MARK: - ElementList (port of RunnerClient/ElementList.swift and PageSource's Frame/PageNode)

data class Frame(val x: Double, val y: Double, val width: Double, val height: Double) {
    val maxX get() = x + width
    val maxY get() = y + height

    fun intersection(other: Frame): Frame? {
        val left = maxOf(x, other.x); val top = maxOf(y, other.y)
        val right = minOf(maxX, other.maxX); val bottom = minOf(maxY, other.maxY)
        if (right <= left || bottom <= top) return null
        return Frame(left, top, right - left, bottom - top)
    }

    /** Whether `other` lies inside this rectangle, allowing one point of slack on each side for rounding. */
    fun contains(other: Frame) = other.x >= x - 1 && other.y >= y - 1 && other.maxX <= maxX + 1 && other.maxY <= maxY + 1
}

data class PageNode(val depth: Int, val kind: String, val label: String, val value: String, val identifier: String, val frame: Frame)

/**
 * Chooses which elements a model is shown, and numbers them from 1 in tree order. An element is
 * listed when its kind is one a user acts on or reads, it is not part of the keyboard, at least 4
 * points of it are on screen each way (its frame is clipped to the screen), it has a label or an
 * identifier, and it adds something: an Image inside a listed element is part of that control, a
 * StaticText inside a listed element that already says it is dropped, and an element with the same
 * label and visible frame as one already listed is a duplicate. Labels carry state: a switch reads
 * "Airplane mode (off)", a field with a value "Search (cats)".
 */
object ElementList {
    fun elements(nodes: List<PageNode>, screen: Frame): List<ScreenElement> {
        val listed = ArrayList<ScreenElement>()
        val ancestors = ArrayList<Ancestor>()
        for (node in nodes) {
            while (ancestors.isNotEmpty() && ancestors.last().depth >= node.depth) ancestors.removeAt(ancestors.size - 1)
            val inKeyboard = node.kind == "Keyboard" || ancestors.lastOrNull()?.inKeyboard == true
            val entry = Ancestor(node.depth, node.frame, inKeyboard, null)
            try {
                if (inKeyboard || node.kind !in listedKinds) continue
                val visible = node.frame.intersection(screen) ?: continue
                if (visible.width < minimumVisibleSide || visible.height < minimumVisibleSide) continue
                val label = displayLabel(node)
                if (label.isEmpty() && node.identifier.isEmpty()) continue
                val rawLabel = oneLine(node.label)
                val enclosing = ancestors.filter { it.listedLabel != null && it.frame.contains(node.frame) }
                if (node.kind == "Image" && enclosing.isNotEmpty()) continue
                if (node.kind == "StaticText" && rawLabel.isNotEmpty() && enclosing.any { says(rawLabel, it.listedLabel ?: "") }) continue
                if (listed.any { it.label == label && Frame(it.x, it.y, it.width, it.height) == visible }) continue
                listed.add(ScreenElement(listed.size + 1, node.kind, label, node.identifier, visible.x, visible.y, visible.width, visible.height))
                entry.listedLabel = rawLabel
            } finally {
                ancestors.add(entry)
            }
        }
        return addingUnlistedKeys(listed)
    }

    /** The label of a key the tree left out. */
    const val unlistedKeyLabel = "unlabelled key"

    /**
     * Adds, at the end of the list, the keys of a keypad that the tree left out: an empty cell of a grid
     * of same-sized keys (at least five keys in two or more rows and columns, at most two empty cells).
     */
    fun addingUnlistedKeys(listed: List<ScreenElement>): List<ScreenElement> {
        val keys = listed.filter { it.kind == "Key" }
        val grids = keys.groupBy { listOf(Math.rint(it.width), Math.rint(it.height)) }
        val result = ArrayList(listed)
        for (size in grids.keys.sortedWith(compareBy({ it[0] }, { it[1] }))) {
            val grid = grids[size] ?: continue
            if (grid.size < 5) continue
            val columns = grid.map { Math.rint(it.x) }.toSortedSet()
            val rows = grid.map { Math.rint(it.y) }.toSortedSet()
            if (columns.size < 2 || rows.size < 2) continue
            val empty = ArrayList<Frame>()
            for (y in rows) for (x in columns) {
                val cx = x + size[0] / 2; val cy = y + size[1] / 2
                val covered = result.any { cx >= it.x && cx <= it.x + it.width && cy >= it.y && cy <= it.y + it.height }
                if (!covered) empty.add(Frame(x, y, size[0], size[1]))
            }
            if (empty.size > 2) continue
            for (cell in empty) result.add(ScreenElement(result.size + 1, "Key", unlistedKeyLabel, "", cell.x, cell.y, cell.width, cell.height))
        }
        return result
    }

    /** Element kinds a user can act on or read. */
    val listedKinds = setOf(
        "Button", "Key", "Cell", "Link", "Switch", "Toggle", "CheckBox", "RadioButton",
        "TextField", "SecureTextField", "SearchField", "TextView", "Slider", "Stepper", "PickerWheel",
        "Icon", "MenuItem", "MenuButton", "PopUpButton", "ToolbarButton", "ComboBox", "Tab",
        "DisclosureTriangle", "IncrementArrow", "DecrementArrow", "PageIndicator",
        "StaticText", "Image", "ProgressIndicator", "ActivityIndicator",
        "RatingIndicator", "ValueIndicator", "LevelIndicator",
    )

    private val onOffKinds = setOf("Switch", "Toggle", "CheckBox", "RadioButton")
    private val valueKinds = setOf(
        "StaticText", "TextField", "SecureTextField", "SearchField", "TextView", "Slider", "Stepper",
        "PickerWheel", "PageIndicator", "ProgressIndicator", "RatingIndicator", "ValueIndicator", "LevelIndicator",
    )
    private const val minimumVisibleSide = 4.0

    private class Ancestor(val depth: Int, val frame: Frame, val inKeyboard: Boolean, var listedLabel: String?)

    /** The label shown to the model, with the value folded in where it carries state or content. */
    fun displayLabel(node: PageNode): String {
        val label = oneLine(node.label)
        val value = oneLine(node.value)
        if (node.kind in onOffKinds) {
            if (label.isEmpty() || value.isEmpty()) return label
            return "$label (${when (value) { "1" -> "on"; "0" -> "off"; else -> value }})"
        }
        if (node.kind !in valueKinds || value.isEmpty() || value == label) return label
        return if (label.isEmpty()) value else "$label ($value)"
    }

    /** Whether `text` is all of `label` or a run of its comma-separated parts. */
    private fun says(text: String, label: String) =
        text == label || label.startsWith("$text, ") || label.endsWith(", $text") || label.contains(", $text, ")

    private fun oneLine(text: String): String {
        if (!text.contains('\n') && !text.contains('\r')) return text
        return text.split('\n', '\r').map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" ")
    }
}
