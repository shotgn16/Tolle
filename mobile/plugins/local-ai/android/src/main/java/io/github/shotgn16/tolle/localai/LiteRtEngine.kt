package io.github.shotgn16.tolle.localai

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.RepetitionPenaltyConfig
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import java.util.concurrent.CountDownLatch
import kotlin.random.Random

private typealias LiteRt = com.google.ai.edge.litertlm.Engine

/**
 * Google AI Edge models (.litertlm), with the same engine as the AI Edge Gallery app.
 * (In Kotlin because Google's library is made for it; the rest of the plugin is Java.)
 *
 * accelerator: auto | gpu | cpu. "auto" tries the graphics chip, then falls back to the processor.
 */
internal class LiteRtEngine(path: String, cacheDir: String, private val size: Int, threads: Int, accelerator: String) : Engine {

    private val engine: LiteRt
    private val used: String

    @Volatile private var current: Conversation? = null

    @Volatile private var stopped = false

    init {
        fun start(backend: Backend, tokens: Int?): LiteRt {
            val e = LiteRt(EngineConfig(modelPath = path, backend = backend, maxNumTokens = tokens, cacheDir = cacheDir))
            e.initialize()
            return e
        }
        var ready: LiteRt? = null
        var on = "CPU"
        var problem: Exception = IllegalStateException("This model couldn't be started.")
        if (accelerator != "cpu") {
            try {
                ready = start(Backend.GPU(), size)
                on = "GPU"
            } catch (e: Exception) {
                problem = e
            }
        }
        if (ready == null && accelerator != "gpu") {
            ready = try {
                start(Backend.CPU(threads), size)
            } catch (e: Exception) {
                // Some models are built for one fixed context size: let the model choose.
                start(Backend.CPU(threads), null)
            }
        }
        engine = ready ?: throw problem
        used = on
    }

    override fun generate(r: Engine.Request, listener: Engine.Listener): Engine.Answer {
        stopped = false
        val all = (0 until r.messages.length()).map { r.messages.getJSONObject(it) }.map { it.getString("role") to it.getString("content") }
        val system = all.filter { it.first == "system" }.joinToString("\n\n") { it.second }
        val turns = all.filter { it.first != "system" }
        require(turns.isNotEmpty()) { "There is nothing to answer." }
        val config = ConversationConfig(
            systemInstruction = if (system.isEmpty()) null else Contents.of(system),
            initialMessages = turns.dropLast(1).map { (role, text) -> if (role == "assistant") Message.model(text) else Message.user(text) },
            samplerConfig = SamplerConfig(topK = r.topK, topP = r.topP.toDouble(), temperature = r.temperature.toDouble(), seed = Random.nextInt(1, Int.MAX_VALUE)),
        )

        val answer = Engine.Answer()
        val started = System.currentTimeMillis()
        val done = CountDownLatch(1)
        var first = 0L
        var finish = "stop"
        var failure: Throwable? = null
        val conversation = engine.createConversation(config)
        current = conversation
        try {
            conversation.sendMessageStream(
                Message.user(turns.last().second),
                object : MessageCallback {
                    override fun onMessage(message: Message) {
                        message.finishReason?.let { finish = it }
                        val text = message.contents.toString()
                        val thought = message.channels.values.joinToString("")
                        if (text.isEmpty() && thought.isEmpty()) return
                        if (first == 0L) first = System.currentTimeMillis()
                        answer.tokens++ // one piece of text per token
                        if (thought.isNotEmpty()) listener.onText(thought, true)
                        if (text.isNotEmpty()) listener.onText(text, false)
                    }

                    override fun onDone() = done.countDown()

                    override fun onError(throwable: Throwable) {
                        failure = throwable
                        done.countDown()
                    }
                },
                repetitionPenaltyConfig = RepetitionPenaltyConfig(repetitionPenalty = maxOf(1f, r.repeatPenalty)),
                maxOutputToken = r.maxTokens,
                thinkingConfig = ThinkingConfig(enableThinking = r.thinking),
            )
            done.await()
        } finally {
            current = null
            conversation.close()
        }
        failure?.let {
            if (!stopped) {
                val why = it.message ?: "The model stopped unexpectedly."
                val long = listOf("too long", "exceed").any { w -> why.contains(w, ignoreCase = true) }
                throw IllegalStateException(if (long) "prompt_too_long" else why)
            }
        }
        // The engine reports "stop" for reaching maxTokens too, so count.
        val full = answer.tokens >= r.maxTokens - 1 || finish == "max_tokens"
        answer.reason = if (stopped) "cancelled" else if (full) "length" else "stop"
        val now = System.currentTimeMillis()
        answer.promptMs = (if (first == 0L) now else first) - started
        answer.writeMs = if (first == 0L) 0 else now - first
        return answer
    }

    override fun stop() {
        stopped = true
        try {
            current?.cancelProcess()
        } catch (e: IllegalStateException) {
            // it finished in the meantime
        }
    }

    override fun close() = engine.close()

    override fun backend() = used

    override fun contextSize() = size
}
