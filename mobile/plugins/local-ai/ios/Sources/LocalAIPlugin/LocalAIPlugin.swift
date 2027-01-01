import Capacitor
import Foundation
import Security
import UIKit
import UniformTypeIdentifiers

/// Download, keep and run AI models on this phone. The app side is web/core/local-models.js.
@objc(LocalAIPlugin)
public class LocalAIPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "LocalAIPlugin"
    public let jsName = "LocalAI"
    public let pluginMethods: [CAPPluginMethod] = [
        "info", "setToken", "list", "download", "remove", "importModel", "loadModel", "generate", "stop", "unload"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let store = ModelStore()
    private let runner = Runner()
    private var picking: CAPPluginCall?

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(leaving), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(returning), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc private func leaving() {
        runner.pause(true)
        // A few seconds to finish the step in hand before iOS suspends Tolle.
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(task) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { UIApplication.shared.endBackgroundTask(task) }
        // iOS closes the apps that use the most memory first, and Tolle would have to start all over. If no answer is being
        // written (the screen is kept on for those), let go of the model: it's loaded again for the next answer.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, UIApplication.shared.applicationState == .background, !UIApplication.shared.isIdleTimerDisabled else { return }
            Task { await self.runner.unload() }
        }
    }

    @objc private func returning() { runner.pause(false) }

    // MARK: about this phone

    private static var threads: Int { max(2, min(4, ProcessInfo.processInfo.activeProcessorCount - 2)) }

    @objc func info(_ call: CAPPluginCall) {
        call.resolve([
            "platform": "ios", "memory": ProcessInfo.processInfo.physicalMemory, "free": store.freeSpace,
            "gguf": true, "litertlm": true, "threads": Self.threads, "token": Token.get() != nil
        ])
    }

    @objc func setToken(_ call: CAPPluginCall) {
        Token.set((call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
        call.resolve()
    }

    // MARK: models on this phone

    @objc func list(_ call: CAPPluginCall) {
        Task { call.resolve(["models": await store.list(), "free": store.freeSpace]) }
    }

    @objc func download(_ call: CAPPluginCall) {
        guard let model = call.getObject("model") else { call.reject("No model given."); return }
        let wifiOnly = call.getBool("wifiOnly") ?? true
        Task {
            do { try await store.download(model, token: Token.get(), wifiOnly: wifiOnly); call.resolve() } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        Task {
            do { await runner.unload(only: id); try await store.remove(id); call.resolve() } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func importModel(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            picking = call
            let types = [UTType(filenameExtension: "gguf"), UTType(filenameExtension: "litertlm"), .data].compactMap { $0 }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types)
            picker.delegate = self
            bridge?.viewController?.present(picker, animated: true)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        picking?.resolve(["cancelled": true])
        picking = nil
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = picking, let url = urls.first else { return }
        picking = nil
        do { call.resolve(["id": try store.importFile(url)]) } catch { call.reject(error.localizedDescription) }
    }

    // MARK: run a model

    @objc func loadModel(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let context = call.getInt("contextSize") ?? 4096
        let wanted = call.getInt("threads") ?? 0
        let threads = wanted > 0 ? wanted : Self.threads
        let accelerator = call.getString("accelerator") ?? "auto"
        Task {
            do {
                guard store.isReady(id) else {
                    throw ModelError("This model isn't on this device. Open Settings → AI → AI models to download it.")
                }
                let engine = try await runner.load(id: id, path: store.file(id).path, context: context, threads: threads, accelerator: accelerator)
                var out: [String: Any] = ["backend": engine.backend, "contextSize": engine.contextSize]
                for key in ["template", "bos", "eos", "description"] { out[key] = engine.info(key) }
                call.resolve(out)
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func generate(_ call: CAPPluginCall) {
        var r = ModelRequest()
        r.prompt = call.getString("prompt") ?? ""
        r.messages = (call.getArray("messages") ?? []).compactMap { $0 as? [String: Any] }
            .map { ($0["role"] as? String ?? "user", $0["content"] as? String ?? "") }
        r.thinking = call.getBool("thinking") ?? false
        r.maxTokens = call.getInt("maxTokens") ?? 1024
        r.topK = call.getInt("topK") ?? 40
        r.topP = call.getFloat("topP") ?? 0.95
        r.temperature = call.getFloat("temperature") ?? 0.6
        r.repeatPenalty = call.getFloat("repeatPenalty") ?? 1.1
        let writer = Writer(request: call.getInt("request") ?? 0) { [weak self] in self?.notifyListeners("text", data: $0) }
        let request = r
        Task {
            await MainActor.run { UIApplication.shared.isIdleTimerDisabled = true }
            do {
                let a = try await runner.generate(request) { writer.add($0, thinking: $1) }
                let (text, thinking) = writer.finish()
                call.resolve(["text": text, "thinking": thinking, "reason": a.reason, "tokens": a.tokens,
                              "promptTokens": a.promptTokens, "promptMs": a.promptMs, "writeMs": a.writeMs])
            } catch { call.reject(error.localizedDescription) }
            await MainActor.run { UIApplication.shared.isIdleTimerDisabled = false }
        }
    }

    @objc func stop(_ call: CAPPluginCall) { runner.stop(); call.resolve() }

    @objc func unload(_ call: CAPPluginCall) {
        Task { await runner.unload(); call.resolve() }
    }
}

/// Holds the one loaded model and lets one request run at a time.
private final class Runner {
    private let lock = NSLock()
    private var engine: ModelEngine?
    private var key = ""
    private var id = ""
    private var last: Task<Void, Never>?

    private func now() -> (ModelEngine?, String, String) {
        lock.lock(); defer { lock.unlock() }
        return (engine, key, id)
    }

    private func set(_ e: ModelEngine?, _ k: String, _ i: String) {
        lock.lock(); defer { lock.unlock() }
        engine = e; key = k; id = i
    }

    /// Runs `work` after everything asked for earlier has finished.
    private func inTurn<T>(_ work: @escaping () async throws -> T) async throws -> T {
        let task: Task<T, Error> = {
            lock.lock(); defer { lock.unlock() }
            let before = last
            let t = Task { await before?.value; return try await work() }
            last = Task { _ = await t.result }
            return t
        }()
        return try await task.value
    }

    func load(id: String, path: String, context: Int, threads: Int, accelerator: String) async throws -> ModelEngine {
        try await inTurn { [self] in
            let k = "\(id)|\(context)|\(threads)|\(accelerator)"
            let (old, oldKey, _) = now()
            if let old, oldKey == k { return old }
            set(nil, "", "")
            await old?.close()
            let e: ModelEngine
            if id.hasSuffix(".gguf") {
                e = try LlamaEngine(path: path, contextSize: context, threads: threads, accelerator: accelerator)
            } else {
                let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("litertlm")
                try? FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
                e = try await LiteRtEngine(path: path, cacheDir: cache.path, contextSize: context, threads: threads, accelerator: accelerator)
            }
            set(e, k, id)
            return e
        }
    }

    func generate(_ r: ModelRequest, onText: @escaping (String, Bool) -> Void) async throws -> ModelAnswer {
        try await inTurn { [self] in
            guard let e = now().0 else { throw ModelError("No model is loaded.") }
            return try await e.generate(r, onText: onText)
        }
    }

    func unload(only wanted: String? = nil) async {
        if let wanted, now().2 != wanted { return }
        stop()
        try? await inTurn { [self] in
            let (e, _, _) = now()
            set(nil, "", "")
            await e?.close()
        }
    }

    func stop() { now().0?.stop() }
    func pause(_ paused: Bool) { now().0?.pause(paused) }
}

/// Collects the answer and sends it to the screen a few times a second (not per word, which is slow).
private final class Writer {
    private let lock = NSLock()
    private let request: Int
    private let send: ([String: Any]) -> Void
    private var text = "", thinking = "", newText = "", newThinking = ""
    private var last = Date.distantPast

    init(request: Int, send: @escaping ([String: Any]) -> Void) { self.request = request; self.send = send }

    func add(_ s: String, thinking thought: Bool) {
        lock.lock(); defer { lock.unlock() }
        if thought { thinking += s; newThinking += s } else { text += s; newText += s }
        if Date().timeIntervalSince(last) > 0.15 { flush() }
    }

    private func flush() {
        last = Date()
        send(["request": request, "text": newText, "thinking": newThinking])
        newText = ""; newThinking = ""
    }

    func finish() -> (String, String) {
        lock.lock(); defer { lock.unlock() }
        flush()
        return (text, thinking)
    }
}

/// The optional Hugging Face access token, kept in the iPhone's keychain.
private enum Token {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "io.github.shotgn16.tolle.huggingface"
    ]

    static func get() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func set(_ token: String) {
        SecItemDelete(query as CFDictionary)
        guard !token.isEmpty else { return }
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }
}
