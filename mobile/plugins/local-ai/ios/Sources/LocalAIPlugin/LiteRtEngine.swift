import Foundation
import LiteRTLM

/// Google AI Edge models (.litertlm), with the same engine as the AI Edge Gallery app.
final class LiteRtEngine: ModelEngine {
    let backend: String
    let contextSize: Int
    private var engine: Engine?
    private var current: Conversation?
    private var stopped = false
    private var wentToBackground = false
    private let lock = NSLock()

    /// accelerator: auto | gpu | cpu. "auto" tries the graphics chip, then falls back to the processor.
    init(path: String, cacheDir: String, contextSize: Int, threads: Int, accelerator: String) async throws {
        func start(_ backend: Backend, _ size: Int?) async throws -> Engine {
            let e = Engine(engineConfig: try EngineConfig(modelPath: path, backend: backend, maxNumTokens: size, cacheDir: cacheDir))
            try await e.initialize()
            return e
        }
        var ready: Engine?
        var used = "CPU"
        var problem: Error = ModelError("This model couldn't be started.")
        if accelerator != "cpu" {
            do { ready = try await start(.gpu, contextSize); used = "GPU" } catch { problem = error }
        }
        if ready == nil && accelerator != "gpu" {
            do { ready = try await start(.cpu(threadCount: threads), contextSize) } catch {
                // Some models are built for one fixed context size: let the model choose.
                ready = try await start(.cpu(threadCount: threads), nil)
            }
        }
        guard let ready else { throw problem }
        engine = ready
        backend = used
        self.contextSize = contextSize
    }

    func info(_ key: String) -> String { "" }

    private func begin(_ c: Conversation) {
        lock.lock(); defer { lock.unlock() }
        current = c; stopped = false; wentToBackground = false
    }

    private func end() -> (stopped: Bool, background: Bool) {
        lock.lock(); defer { lock.unlock() }
        current = nil
        return (stopped, wentToBackground)
    }

    func generate(_ request: ModelRequest, onText: @escaping (String, Bool) -> Void) async throws -> ModelAnswer {
        guard let engine else { throw ModelError("No model is loaded.") }
        let system = request.messages.filter { $0.role == "system" }.map(\.content).joined(separator: "\n\n")
        let turns = request.messages.filter { $0.role != "system" }
        guard let last = turns.last else { throw ModelError("There is nothing to answer.") }
        let config = ConversationConfig(
            systemMessage: system.isEmpty ? nil : Message(system, role: .system),
            initialMessages: turns.dropLast().map { Message($0.content, role: $0.role == "assistant" ? .model : .user) },
            samplerConfig: try SamplerConfig(
                topK: request.topK, topP: request.topP, temperature: request.temperature, seed: Int.random(in: 1..<Int(Int32.max))))
        let conversation = try await engine.createConversation(with: config)
        begin(conversation)
        var answer = ModelAnswer()
        var finish = "stop"
        let started = Date()
        var first: Date?
        do {
            let stream = conversation.sendMessageStream(
                Message(last.content),
                repetitionPenaltyConfig: RepetitionPenaltyConfig(repetitionPenalty: max(1, request.repeatPenalty)),
                maxOutputTokens: request.maxTokens,
                thinkingConfig: ThinkingConfig(enableThinking: request.thinking))
            for try await message in stream {
                if let reason = message.finishReason { finish = reason }
                let text = message.toString
                let thought = message.channels.values.joined()
                if text.isEmpty && thought.isEmpty { continue }
                if first == nil { first = Date() }
                answer.tokens += 1      // one piece of text per token
                if !thought.isEmpty { onText(thought, true) }
                if !text.isEmpty { onText(text, false) }
            }
        } catch {
            let was = end()
            conversation.close()
            if was.stopped { answer.reason = "cancelled"; return answer }
            if was.background { throw ModelError("The phone paused the model because Tolle wasn't on screen. Keep Tolle open while it writes, then try again.") }
            let why = error.localizedDescription
            if why.lowercased().contains("too long") || why.lowercased().contains("exceed") { throw ModelError("prompt_too_long") }
            throw error
        }
        let was = end()
        conversation.close()
        // The engine reports "stop" for reaching maxTokens too, so count.
        let full = answer.tokens >= request.maxTokens - 1 || finish == "max_tokens"
        answer.reason = was.stopped ? "cancelled" : full ? "length" : "stop"
        let now = Date()
        answer.promptMs = (first ?? now).timeIntervalSince(started) * 1000
        answer.writeMs = first.map { now.timeIntervalSince($0) * 1000 } ?? 0
        return answer
    }

    func stop() {
        lock.lock(); defer { lock.unlock() }
        stopped = true
        try? current?.cancel()
    }

    func pause(_ paused: Bool) {
        lock.lock(); defer { lock.unlock() }
        if paused { wentToBackground = true }
    }

    func close() async { engine = nil }
}
