import Foundation

struct ModelRequest {
    var prompt = ""                                       // finished prompt text (GGUF models)
    var messages: [(role: String, content: String)] = []  // LiteRT-LM applies the model's own template
    var thinking = false
    var maxTokens = 1024
    var topK = 40
    var topP: Float = 0.95
    var temperature: Float = 0.6
    var repeatPenalty: Float = 1.1
}

struct ModelAnswer {
    var reason = "stop"      // stop | length | cancelled
    var tokens = 0
    var promptTokens = 0
    var promptMs = 0.0
    var writeMs = 0.0
}

struct ModelError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

/// A loaded model. One request at a time.
protocol ModelEngine: AnyObject {
    var backend: String { get }          // "GPU" or "CPU"
    var contextSize: Int { get }
    func info(_ key: String) -> String
    func generate(_ request: ModelRequest, onText: @escaping (_ text: String, _ thinking: Bool) -> Void) async throws -> ModelAnswer
    func stop()
    /// iPhones don't let apps use the graphics chip in the background, so writing pauses until Tolle is open again.
    func pause(_ paused: Bool)
    func close() async
}
