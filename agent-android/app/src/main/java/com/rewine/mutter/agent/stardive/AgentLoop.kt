// Port of Stardive's Core/AgentLoop/AgentLoop.swift (Apache-2.0). The Swift actor becomes a class
// whose state lives on one single-threaded dispatcher: like the actor, it interleaves only where it
// suspends. Swift Tasks become Jobs; Task.isCancelled / checkCancellation become isActive / ensureActive.
// The behaviour, the comments' rules and the names follow the Swift file; see its header for the
// full description (turns, early start, taps sent together, interruptions and corrections, local
// commands, risky actions, status).
package com.rewine.mutter.agent.stardive

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Turns utterances into actions on the phone. A loop is one long-lived session. Every utterance is an
 * instruction or a correction.
 *
 * `onStatus` receives what the status pill should show (starting with "Listening", never the same
 * status twice in a row); `onMetrics` one value per task, when it ends. Both are called on the loop's thread.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AgentLoop(
    private val phone: PhoneControl,
    private val model: ActionModel,
    private val config: AgentLoopConfig = AgentLoopConfig(),
    private val clock: AgentClock = SystemClock,
    private val onStatus: (AgentStatus) -> Unit = {},
    private val onMetrics: (TaskMetrics) -> Unit = {},
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))

    private var lastStatus = Statuses.listening
    private var assignment: Assignment? = null
    private var assignmentCount = 0
    /** The turn, local command or pause in progress. Each waits for the one it replaced to unwind. */
    private var work: Job? = null
    /** Pieces of work started and not yet finished, the cancelled ones still unwinding included. */
    private var unfinishedWork = 0
    private var isCountingDown = false
    /** The turn that has the phone, or is queued for it, and the assignment it works on. */
    private var activeTurn: Pair<Int, Int>? = null
    private var turnCount = 0
    /** Resumed when the user says more or finishes the sentence; see `nextSpeech()`. */
    private var speechWaiter: CompletableDeferred<Unit>? = null
    private var speechCount = 0
    private var glance: Glance? = null
    private var isGlancing = false
    /** When the loop last acted on the phone without waiting for the screen to settle; null once it has. */
    private var unsettledSince: Long? = null
    /** Whether the last thing performed was `open`, which returns only once the app has drawn its first screen. */
    private var lastTouchDrewItsScreen = false
    /** Android addition: what this session finished, oldest first, shown to the model as "Done earlier". */
    private val finished = ArrayDeque<String>()

    companion object {
        /** How long after an action the screen may still be moving, in seconds. */
        private const val unsettledWindow = 1.5
    }

    init {
        onStatus(Statuses.listening)
    }

    /** Ends the session: cancels all work. */
    fun close() {
        scope.launch { stopNow() }
        scope.coroutineContext[Job]?.cancel()
    }

    // MARK: - What the app calls

    /**
     * Acts on a finished utterance: a local command runs at once, anything else interrupts the running task and
     * starts a turn. `fresh` (an Android addition) starts a new task even inside the correction window: for
     * typed or scheduled commands, which are never corrections of the one before.
     */
    fun handleUtterance(utterance: String, fresh: Boolean = false) { scope.launch { utteranceArrived(utterance, fresh) } }

    /** Call with each partial transcript while the user is speaking. */
    fun handlePartial(partial: String) { scope.launch { partialArrived(partial) } }

    /** Cancels the countdown before a risky action, which is then never performed, and ends the task. */
    @Volatile private var confirmedEarly = false

    /** Android addition: the user approved the pending risky action; it runs without waiting out the countdown. */
    fun confirmPendingNow() { confirmedEarly = true }

    fun cancelPendingConfirmation() {
        scope.launch {
            if (isCountingDown) dismiss(Statuses.halted("Cancelled", lastStatus.detail))
        }
    }

    /** Halts the current task and any countdown. The loop stays ready for the next utterance. */
    fun stop() { scope.launch { stopNow() } }

    private fun stopNow() = dismiss(Statuses.halted("Stopped", ""))

    private fun utteranceArrived(utterance: String, fresh: Boolean = false) {
        val heard = utterance.trim()
        if (heard.isEmpty()) return
        LocalCommand.from(heard)?.let { run(it, heard); return }
        val now = clock.now()
        val current = assignment
        if (current != null && !current.isSpoken && activeTurn?.second == current.id) {
            // A turn is already working from this sentence's partial transcript. It carries on with the finished sentence.
            current.spoken = heard
            current.isSpoken = true
            current.spokenAt = now
            speechMoved()
            return
        }
        begin(heard, isSpoken = true, now = now, fresh = fresh)
    }

    /** Starts a turn on `heard`: a correction of the current task while it accepts one, otherwise a fresh task. */
    private fun begin(heard: String, isSpoken: Boolean, now: Long, fresh: Boolean = false) {
        val corrected = assignment
        // Android addition: how to take this sentence back if the model finds it wasn't meant for the agent.
        val undo: () -> Unit
        var resumes = false
        if (!fresh && corrected != null && corrected.acceptsCorrection(now, config.correctionWindow)) {
            undo = corrected.saved()
            resumes = corrected.endedAt == null && !corrected.awaitingAnswer
            // A sentence whose turn died before it ended is replaced, not kept as an instruction line.
            if (corrected.isSpoken) {
                corrected.earlier = corrected.instruction
                corrected.tried.clear() // a new line may ask for a step again ("tap it again")
            }
            corrected.awaitingAnswer = false
            corrected.spoken = heard
            corrected.isSpoken = isSpoken
            corrected.spokenAt = if (isSpoken) now else null
            corrected.endedAt = null
        } else {
            undo = { assignment = corrected }
            assignmentCount += 1
            assignment = Assignment(id = assignmentCount, spoken = heard, isSpoken = isSpoken, spokenAt = if (isSpoken) now else null)
        }
        val assignment = assignment ?: return
        turnCount += 1
        activeTurn = turnCount to assignment.id
        val turn = Turn(
            serial = turnCount, assignmentID = assignment.id, heard = heard, startedAt = now, spokenAt = assignment.spokenAt,
            metrics = TaskMetrics(instruction = assignment.instruction, utteranceReceivedAt = now),
        )
        turn.undo = undo
        turn.resumes = resumes
        emit(Statuses.thinking(heard))
        startWork { run(turn) }
    }

    private fun partialArrived(partial: String) {
        val heard = partial.trim()
        if (heard.isEmpty()) return
        if (isCountingDown) {
            isCountingDown = false
            work?.cancel()
            speechMoved()
            assignment?.endedAt = clock.now()
            emit(Statuses.listening)
            return
        }
        val now = clock.now()
        val current = assignment
        if (config.startsWhileSpeaking && current != null && !current.isSpoken && activeTurn?.second == current.id) {
            if (current.spoken == heard) return
            current.spoken = heard
            speechMoved()
            return
        }
        if (LocalCommand.from(heard) != null) return
        if (config.startsWhileSpeaking && Transcript.words(heard).size >= 2) {
            begin(heard, isSpoken = false, now = now)
            return
        }
        val hasFreshGlance = glance?.let { (now - it.startedAt) / 1000.0 < config.glanceFreshness } ?: false
        if (unfinishedWork != 0 || isGlancing || hasFreshGlance) return
        isGlancing = true
        glance = Glance(startedAt = now, look = scope.async { takeGlance() })
    }

    // MARK: - Work

    /** Cancels the work in progress and queues `body` to run once that work has unwound. */
    private fun startWork(body: suspend () -> Unit) {
        val previous = work
        previous?.cancel()
        speechMoved()
        isCountingDown = false
        unfinishedWork += 1
        work = scope.launch {
            try {
                withContext(NonCancellable) { previous?.join() }
                body()
            } finally {
                unfinishedWork -= 1
            }
        }
    }

    /** Ends the task for good (it will not be corrected), shows `status`, then returns to listening. */
    private fun dismiss(status: AgentStatus) {
        assignment = null
        emit(status)
        startWork { returnToListening() }
    }

    private suspend fun returnToListening() {
        try { clock.sleep(config.outcomePause) } catch (e: CancellationException) { return }
        if (!currentCoroutineContext().isActive) return
        emit(Statuses.listening)
    }

    private fun emit(status: AgentStatus) {
        if (status == lastStatus) return
        lastStatus = status
        onStatus(status)
    }

    // MARK: - Local commands

    private fun run(command: LocalCommand, heard: String) {
        when (command) {
            LocalCommand.stop -> dismiss(Statuses.halted("Stopped", heard))
            LocalCommand.home -> runOnPhone(Action.Home, heard)
            LocalCommand.back -> runOnPhone(Action.Back, heard)
            // Content further down comes into view when the finger moves up.
            LocalCommand.scrollDown -> runOnPhone(Action.Swipe(SwipeDirection.up), heard)
            LocalCommand.scrollUp -> runOnPhone(Action.Swipe(SwipeDirection.down), heard)
        }
    }

    /** Halts the current task, then performs one action the user asked for directly. */
    private fun runOnPhone(action: Action, heard: String) {
        assignment = null
        emit(Statuses.acting(action, heard))
        startWork { performLocal(action) }
    }

    private suspend fun performLocal(action: Action) {
        try {
            // A look still in flight is waited out, so the phone is never asked two things at once, and dropped.
            collectGlance()
            currentCoroutineContext().ensureActive()
            val observation = Observation(jpeg = null, width = 0.0, height = 0.0, elements = emptyList())
            try {
                onPhone { phone.perform(action, observation) }
            } finally {
                // Cancellation of the request doesn't undo a gesture that reached the phone.
                unsettledSince = clock.now()
            }
            emit(Statuses.listening)
        } catch (e: Throwable) {
            if (!currentCoroutineContext().isActive || e !is TaskFailure) return
            emit(Statuses.failed(e))
            returnToListening()
        }
    }

    // MARK: - Turns

    /** Runs one turn to its end, reports its outcome and metrics, then returns to listening. */
    private suspend fun run(turn: Turn) {
        try {
            currentCoroutineContext().ensureActive()
            pursue(turn)
            turn.metrics.outcome = if (turn.ignored) TaskMetrics.Outcome.Ignored else TaskMetrics.Outcome.Done
        } catch (e: Throwable) {
            when {
                turn.isDone -> turn.metrics.outcome = if (turn.ignored) TaskMetrics.Outcome.Ignored else TaskMetrics.Outcome.Done
                !currentCoroutineContext().isActive || e is CancellationException -> turn.metrics.outcome = TaskMetrics.Outcome.Interrupted
                else -> {
                    val failure = e as? TaskFailure ?: TaskFailure.Model(TaskFailure.describe(e))
                    current(turn)?.let { remember(it.instruction, "failed: ${failure.detail}") }
                    end(turn.assignmentID)
                    emit(Statuses.failed(failure))
                    turn.metrics.outcome = TaskMetrics.Outcome.Failed(failure.detail)
                }
            }
        }
        val cancelled = !currentCoroutineContext().isActive
        if (!cancelled) noteSentenceEnd(turn)
        if (activeTurn?.first == turn.serial) {
            val a = assignment
            if (turn.startedAt != turn.spokenAt && a != null) turn.metrics.instruction = a.instruction
            activeTurn = null
        }
        // Times are counted from the end of the sentence, or from the start of a turn whose sentence never ended.
        val reference = turn.spokenAt ?: turn.startedAt
        turn.metrics.utteranceReceivedAt = reference
        turn.metrics.startedEarlyBy = maxOf(0.0, (reference - turn.startedAt) / 1000.0)
        turn.metrics.firstActionEmittedAfter = turn.firstEmittedAt?.let { (it - reference) / 1000.0 }
        turn.metrics.firstActionPerformedAfter = turn.firstPerformedAt?.let { (it - reference) / 1000.0 }
        turn.metrics.totalTime = (clock.now() - reference) / 1000.0
        onMetrics(turn.metrics)
        if (cancelled || turn.ignored) return
        returnToListening()
    }

    /** Looks, asks and acts until the model says `done`. Throws `TaskFailure`, or `CancellationException` when interrupted. */
    private suspend fun pursue(turn: Turn) {
        var observation = firstLook()
        var lookedAt = clock.now()
        while (true) {
            emit(Statuses.thinking(heard(turn)))
            val decidedFrom = observation
            val stepsBefore = current(turn)?.history?.size ?: 0
            val end = runBatch(observation, turn)
            if (end is BatchEnd.Done) return
            // Checked before settling and looking, which would only delay the error.
            if (turn.metrics.modelCalls - turn.metrics.earlyModelCalls >= config.maxModelCalls) {
                throw TaskFailure.Limit("Stopped after ${config.maxModelCalls} model calls without finishing")
            }
            when {
                end is BatchEnd.AskAgain && (clock.now() - lookedAt) / 1000.0 <= config.earlyLookLifetime -> continue
                end is BatchEnd.AskAgain || (end is BatchEnd.LookAgain && !end.afterTouching) ->
                    observation = onPhone { phone.observe(includeImage = true) }
                end is BatchEnd.LookAgain && lastTouchDrewItsScreen -> {
                    observation = onPhone { phone.observe(includeImage = true) }
                    unsettledSince = null
                }
                else -> observation = settledLook()
            }
            lookedAt = clock.now()
            if (end is BatchEnd.LookAgain && end.afterTouching && observation.sameScreen(decidedFrom)) changedNothing(turn, stepsBefore, decidedFrom)
        }
    }

    /** Waits, with the configured strategy, for the screen to stop changing. */
    private suspend fun settle() {
        onPhone { config.settling.waitUntilSettled(phone, clock) }
        unsettledSince = null
    }

    /** Waits for the screen to stop changing and returns a look at it. */
    private suspend fun settledLook(): Observation {
        val look = onPhone { config.settling.settledLook(phone, clock) }
        unsettledSince = null
        return look
    }

    private sealed interface BatchEnd {
        data object Done : BatchEnd
        /** The model must decide again from a new look. `afterTouching` is false when the batch performed nothing. */
        data class LookAgain(val afterTouching: Boolean) : BatchEnd
        /** The model must decide again because the user has said more, and the batch performed nothing. */
        data object AskAgain : BatchEnd
    }

    /** Makes one model call and performs the actions of its reply as they arrive. */
    private suspend fun runBatch(observation: Observation, turn: Turn): BatchEnd {
        currentCoroutineContext().ensureActive()
        if (!sentenceHasEnded(turn) && turn.metrics.earlyModelCalls >= config.maxEarlyModelCalls) {
            // Enough asked on half a sentence; the next request waits for the whole of it.
            while (!sentenceHasEnded(turn)) nextSpeech()
        }
        val assignment = assignment
        if (assignment == null || !owns(turn)) throw CancellationException()
        noteSentenceEnd(turn)
        val early = !assignment.isSpoken
        val request = ModelRequest(assignment.instruction, observation, assignment.history.toList(), sentenceUnfinished = early, earlier = finished.toList())
        turn.metrics.modelCalls += 1
        if (early) turn.metrics.earlyModelCalls += 1
        val call = ModelCall(model, request, scope)
        // The request stops when the loop stops reading the reply early, and when the turn is interrupted.
        try {
            return carryOut(call.events, observation, if (early) assignment.spoken else null, turn)
        } finally {
            call.cancel()
        }
    }

    /**
     * Performs a reply's actions in order, each against `observation`, until the reply ends, the
     * model says `done`, or an action arrives that the screen can no longer be trusted for.
     * `askedWhileHearing` is the transcript the model was asked with if the user was still speaking.
     */
    private suspend fun carryOut(reply: ReplyEvents, observation: Observation, askedWhileHearing: String?, turn: Turn): BatchEnd {
        var trust = ScreenTrust.asObserved
        var announcedRisk: String? = null
        var sawAction = false
        var touchedPhone = false
        // Null once the sentence has ended as the model heard it; the reply is then an ordinary one.
        var heardThen = askedWhileHearing
        try {
            while (true) {
                val event = reply.next() ?: break
                currentCoroutineContext().ensureActive()
                if (event !is ModelEvent.ActionEvent) {
                    if (event is ModelEvent.Finished) turn.metrics.modelTimings.add(event.timing)
                    continue
                }
                var action = event.action
                // After `done` the reply is read to its end only to collect its timing.
                if (turn.isDone) continue
                if (turn.firstEmittedAt == null) turn.firstEmittedAt = clock.now()
                sawAction = true

                val asked = heardThen
                if (asked != null) {
                    var speech = speech(asked, turn)
                    // "wait" is the model saying that nothing is certain yet. It is never carried out.
                    if (action is Action.Wait) continue
                    val needsRest = needsRestOfSentence(action, observation, asked)
                    if (needsRest && speech == Speech.unchanged) speech = speechAfter(asked, turn)
                    when {
                        speech == Speech.endedAsAsked -> { heardThen = null; noteSentenceEnd(turn) }
                        (speech == Speech.saidMore && !needsRest) || speech == Speech.unchanged -> {}
                        else -> return if (touchedPhone) BatchEnd.LookAgain(true) else BatchEnd.AskAgain
                    }
                }

                // Android addition: a bare `wait` on a finished sentence means nothing in it is a request (a
                // fragment such as "Now", or a video talking): it is dropped like `ignore`, not asked again.
                if (action is Action.Wait && action.seconds <= 0 && heardThen == null && !touchedPhone) action = Action.Ignore
                when (action) {
                    is Action.Done -> {
                        record(CompletedStep(action), turn.assignmentID)
                        current(turn)?.let { it.handled = true; remember(it.instruction, turn.answer ?: action.summary) }
                        end(turn.assignmentID)
                        turn.isDone = true
                        emit(Statuses.done(turn.answer ?: action.summary))
                    }
                    // Android addition: a question ends the turn; the assignment stays open for the answer.
                    is Action.Ask -> {
                        record(CompletedStep(action), turn.assignmentID)
                        assignment?.takeIf { it.id == turn.assignmentID }?.awaitingAnswer = true
                        end(turn.assignmentID)
                        turn.isDone = true
                        emit(AgentStatus(AgentPhase.listening, "Asking", action.text))
                    }
                    is Action.Say -> {
                        record(CompletedStep(action), turn.assignmentID)
                        turn.answer = action.text
                        emit(Statuses.acting(action, action.text))
                    }
                    is Action.Confirm -> announcedRisk = action.what
                    // Android addition: the newest sentence wasn't for the agent. It is taken back; a task it
                    // interrupted carries on, otherwise the turn ends quietly as if nothing was heard.
                    Action.Ignore -> {
                        val undo = turn.undo
                        turn.undo = null
                        undo?.invoke()
                        if (undo != null && turn.resumes) return if (touchedPhone) BatchEnd.LookAgain(true) else BatchEnd.AskAgain
                        turn.isDone = true
                        turn.ignored = true
                        emit(Statuses.listening)
                    }
                    else -> {
                        if (!trust.permits(action)) return BatchEnd.LookAgain(touchedPhone)
                        if (turn.metrics.actions >= config.maxActions) {
                            throw TaskFailure.Limit("Stopped after ${config.maxActions} actions without finishing")
                        }
                        // Android addition: an action already taken on this very screen is not taken again. Either it
                        // changed nothing (a Send that didn't send must not send twice) or it led in a circle back here
                        // (tap A, tap B, tap A...); the model is told and looks again.
                        val screenKey = observation.key()
                        val assignment = current(turn)
                        if (assignment?.tried?.any { (done, on) -> on == screenKey && sameTouch(done, action) } == true) {
                            record(CompletedStep(action, observation.target(action)?.label ?: "", "not done: already tried on this same screen, and it changed nothing or led back here. Try something else, or say what is in the way"), turn.assignmentID)
                            return BatchEnd.LookAgain(touchedPhone)
                        }
                        if (action !is Action.Wait) assignment?.tried?.add(action to screenKey)
                        observation.problem(action)?.let { problem ->
                            record(CompletedStep(action, outcome = "failed: $problem"), turn.assignmentID)
                            return BatchEnd.LookAgain(touchedPhone)
                        }
                        (announcedRisk ?: RiskGate.risk(action, observation))?.let { countDown(it) }
                        announcedRisk = null
                        // Taps that follow in the same reply go to the phone with this one, as long as each would have run anyway.
                        val together = arrayListOf(action)
                        var trustAfter = trust.after(action, observation)
                        while (action.isTap && together.size < config.maxTapsTogether) {
                            if (trustAfter == ScreenTrust.asObserved && config.tapGatherPause > 0) {
                                reply.waitForArrival(config.tapGatherPause)
                                currentCoroutineContext().ensureActive()
                                val a = heardThen
                                if (a != null && speech(a, turn) == Speech.revised) {
                                    return if (touchedPhone) BatchEnd.LookAgain(true) else BatchEnd.AskAgain
                                }
                            }
                            val performed = turn.metrics.actions + together.size
                            val trustNow = trustAfter
                            val next = reply.takeArrivedAction { tap ->
                                if (!tap.isTap || !trustNow.permits(tap) || performed >= config.maxActions ||
                                    observation.problem(tap) != null || RiskGate.risk(tap, observation) != null) false
                                else heardThen?.let { !needsRestOfSentence(tap, observation, it) } ?: true
                            } ?: break
                            together.add(next)
                            trustAfter = trustAfter.after(next, observation)
                        }
                        emit(Statuses.acting(action, heard(turn)))
                        if (!perform(together, observation, turn)) return BatchEnd.LookAgain(true)
                        touchedPhone = true
                        trust = trustAfter
                    }
                }
            }
        } catch (e: Throwable) {
            if (!currentCoroutineContext().isActive || e is CancellationException) throw CancellationException()
            if (turn.isDone) return BatchEnd.Done
            if (e is TaskFailure) throw e
            val asked = heardThen ?: throw TaskFailure.Model(TaskFailure.describe(e))
            // A request made on half a sentence may fail quietly: the model is asked again once the user has said more.
            speechAfter(asked, turn)
            return if (touchedPhone) BatchEnd.LookAgain(true) else BatchEnd.AskAgain
        }
        // A stream whose reader was cancelled ends quietly, so cancellation is checked here.
        currentCoroutineContext().ensureActive()
        if (turn.isDone) return BatchEnd.Done
        val asked = heardThen
        if (asked != null) {
            // Everything the words so far allow is done.
            if (speech(asked, turn) != Speech.unchanged) return if (touchedPhone) BatchEnd.LookAgain(true) else BatchEnd.AskAgain
            if (!touchedPhone) { speechAfter(asked, turn); return BatchEnd.AskAgain }
            if (lastTouchDrewItsScreen) unsettledSince = null else settle()
            speechAfter(asked, turn)
            return BatchEnd.LookAgain(false)
        }
        if (!sawAction) throw TaskFailure.Model("The model returned no actions")
        return BatchEnd.LookAgain(touchedPhone)
    }

    // MARK: - Speech in progress

    private enum class Speech { unchanged, saidMore, revised, endedAsAsked }

    /** Whether `turn` is still the one working on the current assignment. Throws when it is not. */
    private fun owns(turn: Turn): Boolean {
        val a = assignment
        if (a == null || a.id != turn.assignmentID || activeTurn?.first != turn.serial) throw CancellationException()
        return true
    }

    private fun sentenceHasEnded(turn: Turn): Boolean {
        owns(turn)
        return assignment!!.isSpoken
    }

    private fun speech(asked: String, turn: Turn): Speech {
        owns(turn)
        val a = assignment!!
        if (Transcript.sameWords(a.spoken, asked)) return if (a.isSpoken) Speech.endedAsAsked else Speech.unchanged
        return if (Transcript.extends(a.spoken, asked)) Speech.saidMore else Speech.revised
    }

    /** Waits until the user has said more than `asked` or the sentence has ended. */
    private suspend fun speechAfter(asked: String, turn: Turn): Speech {
        while (true) {
            val s = speech(asked, turn)
            if (s != Speech.unchanged) return s
            nextSpeech()
        }
    }

    /** Suspends until the next partial or utterance. */
    private suspend fun nextSpeech() {
        currentCoroutineContext().ensureActive()
        val seen = speechCount
        if (speechCount != seen) return
        val wake = CompletableDeferred<Unit>()
        speechWaiter = wake
        wake.await()
        currentCoroutineContext().ensureActive()
    }

    /** Wakes the turn waiting in `nextSpeech()`, if one is. */
    private fun speechMoved() {
        speechCount += 1
        speechWaiter?.complete(Unit)
        speechWaiter = null
    }

    /**
     * Whether an action from a reply written on the unfinished transcript `heard` must wait for the end
     * of the sentence: it writes or reports something, it is risky, or it is aimed at the name the
     * transcript ends in, which the next word may change.
     */
    private fun needsRestOfSentence(action: Action, observation: Observation, heard: String): Boolean = when (action) {
        is Action.Done, is Action.Say, is Action.Ask, is Action.Confirm, is Action.Type, Action.Enter, Action.Ignore -> true
        is Action.Wait, is Action.Swipe, Action.Home, Action.Back, Action.Recents, Action.Notifications, Action.QuickSettings -> false
        is Action.Open -> Transcript.endsInside(heard, action.app)
        is Action.Tap, is Action.TapPoint -> {
            if (RiskGate.risk(action, observation) != null) true
            else observation.target(action)?.let { Transcript.endsInside(heard, it.label) } ?: false
        }
    }

    /** Records when the sentence a turn started early on ended, once it has. */
    private fun noteSentenceEnd(turn: Turn) {
        val a = assignment
        if (turn.spokenAt != null || a == null || a.id != turn.assignmentID || activeTurn?.first != turn.serial || !a.isSpoken) return
        turn.spokenAt = a.spokenAt
    }

    /** The latest transcript of the sentence a turn works on, for the status detail. */
    private fun heard(turn: Turn): String {
        val a = assignment
        if (a == null || a.id != turn.assignmentID || activeTurn?.first != turn.serial) return turn.heard
        return a.spoken
    }

    /** Shows the seconds left, once per second, before a risky action. Throws when anything cancels the countdown. */
    private suspend fun countDown(what: String) {
        isCountingDown = true
        confirmedEarly = false
        for (secondsLeft in config.confirmationSeconds downTo 1) {
            if (confirmedEarly) break // Android addition: the user tapped "Send now"
            emit(Statuses.confirming(what, secondsLeft))
            clock.sleep(1.0)
            currentCoroutineContext().ensureActive()
        }
        isCountingDown = false
    }

    /**
     * Performs actions and records how they went, even when the turn is interrupted while they are in
     * flight: the next turn's model should know what may have happened. `actions` is one action, or
     * several taps for the phone to send together.
     */
    /** Performs `actions`; false when the phone refused one (recorded as failed, for the model to see). */
    private suspend fun perform(actions: List<Action>, observation: Observation, turn: Turn): Boolean {
        fun target(action: Action) = observation.target(action)?.label ?: ""
        try {
            if (actions.size == 1) phone.perform(actions[0], observation) else phone.performTaps(actions, observation)
        } catch (e: Throwable) {
            if (!currentCoroutineContext().isActive || e is CancellationException) {
                unsettledSince = clock.now()
                for (action in actions) record(CompletedStep(action, target(action), "interrupted; it may not have happened"), turn.assignmentID)
                throw CancellationException()
            }
            // Android addition: a failed action is recorded and the model looks again and tries another way
            // (the prompt's "If one failed, try another way"), rather than ending the task. A locked phone still ends it.
            val failure = TaskFailure.Phone(TaskFailure.describe(e))
            for (action in actions) record(CompletedStep(action, target(action), "failed: ${failure.detail}"), turn.assignmentID)
            if (failure.detail.contains("locked")) throw failure
            unsettledSince = clock.now()
            turn.metrics.actions += actions.size
            return false
        }
        unsettledSince = clock.now()
        lastTouchDrewItsScreen = actions.lastOrNull() is Action.Open
        for (action in actions) record(CompletedStep(action, target(action)), turn.assignmentID)
        turn.metrics.actions += actions.size
        if (turn.firstPerformedAt == null) turn.firstPerformedAt = clock.now()
        currentCoroutineContext().ensureActive()
        return true
    }

    /** Runs a phone request. Its failure becomes `TaskFailure.Phone`; if the work was cancelled meanwhile, the result is discarded. */
    private suspend fun <T> onPhone(request: suspend () -> T): T {
        try {
            val result = request()
            currentCoroutineContext().ensureActive()
            return result
        } catch (e: Throwable) {
            if (!currentCoroutineContext().isActive || e is CancellationException) throw CancellationException()
            throw TaskFailure.Phone(TaskFailure.describe(e))
        }
    }

    /** Adds a step to the history of the assignment a turn belongs to. A turn that outlived its assignment records nothing. */
    private fun record(step: CompletedStep, assignmentID: Int) {
        val a = assignment ?: return
        if (a.id == assignmentID) a.history.add(step)
    }

    /** The assignment `turn` works on, while it is still the current one. */
    private fun current(turn: Turn): Assignment? = assignment?.takeIf { it.id == turn.assignmentID }

    /** Android addition: notes a finished request (with how it ended) for the model's "Done earlier"; keeps the last five. */
    private fun remember(instruction: String, outcome: String) {
        finished.addLast("\"${instruction.replace("\n", " / ").take(200)}\" -> ${outcome.take(200)}")
        while (finished.size > 5) finished.removeFirst()
    }

    /** Android addition: steps after `from` that left the screen exactly as it was are marked, so the model doesn't repeat them. */
    private fun changedNothing(turn: Turn, from: Int, screen: Observation) {
        val a = current(turn) ?: return
        val history = a.history
        for (i in from until history.size) {
            val step = history[i]
            if (step.outcome == "ok" && step.action.touchesPhone && step.action !is Action.Wait) {
                history[i] = step.copy(outcome = "ok, but nothing on the screen changed")
            }
        }
    }

    /** The same action, counting two points within 24 points of each other as the same touch. */
    private fun sameTouch(a: Action, b: Action) =
        if (a is Action.TapPoint && b is Action.TapPoint) Math.hypot(a.x - b.x, a.y - b.y) < 24 else a == b

    /** What identifies a screen for `tried`: its app, keyboard and elements. */
    private fun Observation.key() = Triple(appBundleID, keyboardVisible, elements)

    private fun Observation.sameScreen(other: Observation) =
        elements == other.elements && appBundleID == other.appBundleID && keyboardVisible == other.keyboardVisible

    /** Marks an assignment as ended now, which starts its correction window. */
    private fun end(assignmentID: Int) {
        val a = assignment ?: return
        if (a.id == assignmentID) a.endedAt = clock.now()
    }

    // MARK: - Looking

    /**
     * The look a turn starts from: the glance taken during speech when it is fresh enough, otherwise a
     * new observation, taken after settling when the loop acted on the phone a moment ago.
     */
    private suspend fun firstLook(): Observation {
        val glance = collectGlance()
        currentCoroutineContext().ensureActive()
        val now = clock.now()
        val unsettled = unsettledSince
        return when {
            unsettled != null && (now - unsettled) / 1000.0 < unsettledWindow -> settledLook()
            glance != null && (now - glance.second) / 1000.0 <= config.glanceFreshness -> glance.first
            else -> onPhone { phone.observe(includeImage = true) }
        }
    }

    /** Takes the glance, if there is one, waiting for it to finish so that two requests to the phone never overlap. */
    private suspend fun collectGlance(): Pair<Observation, Long>? {
        val g = glance ?: return null
        glance = null
        return try { g.look.await() } catch (e: CancellationException) { throw e } catch (e: Throwable) { null }
    }

    private suspend fun takeGlance(): Pair<Observation, Long> {
        try {
            val seen = phone.observe(includeImage = true)
            return seen to clock.now()
        } finally {
            isGlancing = false
        }
    }

    /** The instruction the loop is working on, kept after it ends so that a prompt follow-up can correct it. */
    private class Assignment(
        val id: Int,
        var spoken: String,
        var isSpoken: Boolean,
        var spokenAt: Long?,
    ) {
        /** The instruction lines from earlier utterances that the current one corrects; empty for a fresh task. */
        var earlier = ""
        /** Steps performed for this instruction across all of its turns, oldest first. */
        val history = ArrayList<CompletedStep>()
        /** Android addition: actions that changed nothing, with the screen they were tried on. */
        /** Every action taken in this assignment, with the screen it was taken on. */
        val tried = HashSet<Pair<Action, Triple<String, Boolean, List<ScreenElement>>>>()
        /** When the last turn ended; null while one is running. */
        var endedAt: Long? = null

        val instruction: String get() = if (earlier.isEmpty()) spoken else earlier + "\n" + spoken

        /** True after the model asked the user something: their next sentence is the answer. */
        var awaitingAnswer = false
        /** Android addition: true once done. What the user says next is a new request, with this one in "Done earlier". */
        var handled = false

        /** Android addition: a way back to the state now, for a sentence the model then ignores. */
        fun saved(): () -> Unit {
            val e = earlier; val s = spoken; val i = isSpoken; val at = spokenAt; val ended = endedAt; val w = awaitingAnswer
            return { earlier = e; spoken = s; isSpoken = i; spokenAt = at; endedAt = ended; awaitingAnswer = w }
        }

        fun acceptsCorrection(time: Long, window: Double): Boolean {
            if (handled) return false
            val ended = endedAt ?: return true
            // Android addition: a question left unanswered for half a minute is dropped; what comes next is a new request.
            if (awaitingAnswer) return (time - ended) / 1000.0 <= 30
            return (time - ended) / 1000.0 <= window
        }
    }

    /** The state of one turn, owned by the coroutine that runs it. */
    private class Turn(
        val serial: Int,
        val assignmentID: Int,
        val heard: String,
        val startedAt: Long,
        var spokenAt: Long?,
        val metrics: TaskMetrics,
    ) {
        var firstEmittedAt: Long? = null
        var firstPerformedAt: Long? = null
        var answer: String? = null
        var isDone = false
        /** Android addition: takes back the sentence that started this turn; whether a task it interrupted then resumes; whether it was ignored. */
        var undo: (() -> Unit)? = null
        var resumes = false
        var ignored = false
    }

    private class Glance(val startedAt: Long, val look: Deferred<Pair<Observation, Long>>)
}
