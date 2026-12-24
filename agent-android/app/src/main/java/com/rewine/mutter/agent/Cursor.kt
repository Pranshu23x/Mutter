package com.rewine.mutter.agent

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.CornerPathEffect
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.PathInterpolator

/**
 * The agent's pointer, drawn the way Skydive draws its own: a chunky, rounded arrowhead (dark navy into deep
 * teal, white edge) with a soft sky-blue halo, leaving a short dotted trail as it glides to where the agent is
 * about to touch. It never takes touches, and hides while a touch is sent, because some apps ignore touches
 * while another app's window is drawn over them.
 */
class Cursor(private val context: Context) {
    private val wm = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private fun dp(v: Float) = v * density

    /** The cursor's window: room for the halo around the arrow. The arrow's tip sits at (tip, tip). */
    private val size = dp(56f).toInt()
    private val tip = dp(16f)

    private var view: Pointer? = null
    private var params: WindowManager.LayoutParams? = null
    private var glide: ValueAnimator? = null
    private var trail: Trail? = null

    private inner class Pointer : View(context) {
        private val halo = Paint(Paint.ANTI_ALIAS_FLAG)
        private val body = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; pathEffect = CornerPathEffect(dp(3.5f)) }
        private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE; color = Color.WHITE; strokeWidth = dp(2f); pathEffect = CornerPathEffect(dp(3.5f))
        }
        private val shadow = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = 0x40000000; pathEffect = CornerPathEffect(dp(3.5f)) }

        /** Skydive's glyph: an arrowhead pointing up-left, with a shallow notch in its back. */
        private fun glyph(dx: Float, dy: Float) = Path().apply {
            moveTo(tip + dx, tip + dy)                         // tip
            lineTo(tip + dx + dp(20f), tip + dy + dp(7.5f))    // right corner
            lineTo(tip + dx + dp(10.5f), tip + dy + dp(10.5f)) // notch
            lineTo(tip + dx + dp(7.5f), tip + dy + dp(20f))    // bottom corner
            close()
        }

        override fun onDraw(c: Canvas) {
            val cx = tip + dp(10f); val cy = tip + dp(10f)
            halo.shader = RadialGradient(cx, cy, dp(24f), intArrayOf(0x7090D8FF, 0x0090D8FF), null, Shader.TileMode.CLAMP)
            c.drawCircle(cx, cy, dp(24f), halo)
            c.drawPath(glyph(dp(1f), dp(1.5f)), shadow)
            body.shader = LinearGradient(tip, tip, tip + dp(16f), tip + dp(16f), NAVY, TEAL, Shader.TileMode.CLAMP)
            val g = glyph(0f, 0f)
            c.drawPath(g, body)
            c.drawPath(g, edge)
        }
    }

    /** A few fading dots along the last move, from where the cursor was to where it is going. */
    private inner class Trail : View(context) {
        var fromX = 0f; var fromY = 0f; var toX = 0f; var toY = 0f
        var progress = 0f
        private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = SKY }
        override fun onDraw(c: Canvas) {
            if (progress <= 0f) return
            val dots = 7
            for (i in 1..dots) {
                val f = i / (dots + 1f) * progress // only behind the cursor
                val fade = (1f - progress) * 0.6f + 0.4f * (i.toFloat() / dots)
                dot.alpha = (255 * fade * (1f - progress * 0.7f)).toInt().coerceIn(0, 255)
                c.drawCircle(fromX + (toX - fromX) * f, fromY + (toY - fromY) * f, dp(2.6f), dot)
            }
        }
    }

    private fun overlayParams(w: Int, h: Int) = WindowManager.LayoutParams(w, h, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT)
        .apply { gravity = Gravity.TOP or Gravity.START }

    private fun create(): Boolean {
        val m = context.resources.displayMetrics
        val t = Trail()
        if (runCatching { wm.addView(t, overlayParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)) }.isSuccess) trail = t
        val p = Pointer()
        // Appears mid-screen and travels to its first target, so the movement is visible.
        val lp = overlayParams(size, size).apply { x = m.widthPixels / 2; y = m.heightPixels / 2 }
        if (runCatching { wm.addView(p, lp) }.isFailure) return false
        view = p; params = lp
        p.alpha = 0f; p.animate().alpha(1f).setDuration(150).start()
        return true
    }

    /** Glides to (x, y) in screen pixels, leaving a dotted trail. Call on the main thread. */
    fun moveTo(x: Float, y: Float) {
        if (view == null && !create()) return
        val v = view ?: return
        val p = params ?: return
        v.visibility = View.VISIBLE
        trail?.visibility = View.VISIBLE
        val fromX = p.x; val fromY = p.y
        val toX = (x - tip).toInt(); val toY = (y - tip).toInt()
        trail?.apply { this.fromX = fromX + tip; this.fromY = fromY + tip; this.toX = x; this.toY = y }
        glide?.cancel()
        glide = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 60 // lands with the touch: every frame moves a window on the main thread, which the touch waits for
            interpolator = PathInterpolator(0.2f, 0f, 0f, 1f) // quick start, soft landing
            addUpdateListener {
                val f = it.animatedValue as Float
                p.x = (fromX + (toX - fromX) * f).toInt(); p.y = (fromY + (toY - fromY) * f).toInt()
                runCatching { wm.updateViewLayout(v, p) }
                trail?.apply { progress = f; invalidate() }
            }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) {
                    // The trail fades out once the cursor has landed.
                    trail?.animate()?.alpha(0f)?.setDuration(250)?.withEndAction { trail?.apply { progress = 0f; alpha = 1f; invalidate() } }?.start()
                }
            })
            start()
        }
    }

    fun setVisible(visible: Boolean) {
        view?.visibility = if (visible) View.VISIBLE else View.GONE
        trail?.visibility = if (visible) View.VISIBLE else View.GONE
    }

    fun hide() {
        glide?.cancel()
        view?.let { runCatching { wm.removeView(it) } }
        trail?.let { runCatching { wm.removeView(it) } }
        view = null; params = null; trail = null
    }

    companion object {
        val NAVY = Color.parseColor("#0B1640")
        val TEAL = Color.parseColor("#0E5A6B")
        val SKY = Color.parseColor("#8CD3FF")
    }
}
