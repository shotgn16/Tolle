import Foundation
import TolleLlama

/// GGUF models (the kind PocketPal uses), with llama.cpp on the graphics chip (Metal) or processor.
final class LlamaEngine: ModelEngine {
    let backend: String
    let contextSize: Int
    private var handle: OpaquePointer?
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "tolle.llama", qos: .userInitiated)

    init(path: String, contextSize: Int, threads: Int, accelerator: String) throws {
        tolle_llama_init(nil)
        #if targetEnvironment(simulator)
        let gpu = false
        #else
        let gpu = accelerator != "cpu"
        #endif
        var error = [CChar](repeating: 0, count: 256)
        var h = tolle_llama_load(path, Int32(contextSize), Int32(threads), gpu ? -1 : 0, &error, 256)
        var used = gpu ? "GPU" : "CPU"
        if h == nil && gpu && accelerator == "auto" {
            h = tolle_llama_load(path, Int32(contextSize), Int32(threads), 0, &error, 256)
            used = "CPU"
        }
        guard let h else { throw ModelError(String(cString: error)) }
        handle = h
        backend = used
        self.contextSize = Int(tolle_llama_n_ctx(h))
    }

    func info(_ key: String) -> String {
        guard let handle else { return "" }
        return String(cString: tolle_llama_info(handle, key))
    }

    private final class Sink {
        let onText: (String, Bool) -> Void
        init(_ onText: @escaping (String, Bool) -> Void) { self.onText = onText }
    }

    func generate(_ request: ModelRequest, onText: @escaping (String, Bool) -> Void) async throws -> ModelAnswer {
        guard let handle else { throw ModelError("No model is loaded.") }
        return try await withCheckedThrowingContinuation { done in
            queue.async {
                var params = tolle_llama_params(
                    max_tokens: Int32(request.maxTokens), top_k: Int32(request.topK), top_p: request.topP,
                    temperature: request.temperature, repeat_penalty: request.repeatPenalty, seed: 0)
                var stats = tolle_llama_stats()
                let sink = Unmanaged.passRetained(Sink(onText))
                let code = tolle_llama_generate(handle, request.prompt, &params, { text, length, user in
                    guard let text, let user else { return false }
                    let data = Data(bytes: text, count: Int(length))
                    Unmanaged<Sink>.fromOpaque(user).takeUnretainedValue().onText(String(decoding: data, as: UTF8.self), false)
                    return true
                }, sink.toOpaque(), &stats)
                sink.release()
                if code == -2 { done.resume(throwing: ModelError("prompt_too_long")); return }
                if code < 0 {
                    done.resume(throwing: ModelError("The model stopped working on this request. Try again, or choose a smaller model."))
                    return
                }
                done.resume(returning: ModelAnswer(
                    reason: code == 0 ? "stop" : code == 1 ? "length" : "cancelled", tokens: Int(stats.tokens),
                    promptTokens: Int(stats.prompt_tokens), promptMs: stats.prompt_ms, writeMs: stats.generate_ms))
            }
        }
    }

    func stop() {
        lock.lock(); defer { lock.unlock() }
        if let handle { tolle_llama_stop(handle) }
    }

    func pause(_ paused: Bool) {
        lock.lock(); defer { lock.unlock() }
        if let handle { tolle_llama_pause(handle, paused) }
    }

    func close() async {
        stop()
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            queue.async {
                self.lock.lock()
                let h = self.handle
                self.handle = nil
                self.lock.unlock()
                if let h { tolle_llama_free(h) }
                done.resume()
            }
        }
    }
}
