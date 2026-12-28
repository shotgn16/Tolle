import CryptoKit
import Foundation

/// Model files on this phone. Each model is a file plus a small .json beside it with its details and state:
/// downloading | waiting | importing | checking | ready | error.
///
/// iOS does the downloading in the background: it carries on when Tolle isn't on screen and resumes after a
/// lost connection. Every finished file is checked before it can be used.
final class ModelStore: NSObject, URLSessionDownloadDelegate {
    typealias Model = [String: Any]

    private let dir: URL
    private let lock = NSRecursiveLock()
    private let worker = DispatchQueue(label: "tolle.models", qos: .utility)
    private var busy = Set<String>()
    private var session: URLSession!
    private let spare: Int64 = 500 * 1024 * 1024     // always leave this much storage free

    override init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var folder = base.appendingPathComponent("models", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true           // big, and easy to download again
        try? folder.setResourceValues(values)
        dir = folder
        super.init()
        let config = URLSessionConfiguration.background(withIdentifier: "io.github.shotgn16.tolle.models")
        config.isDiscretionary = false
        config.sessionSendsLaunchEvents = true
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    static func check(_ id: String) throws -> String {
        guard id.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\\.(gguf|litertlm)$", options: .regularExpression) != nil else {
            throw ModelError("That isn't a model file Tolle can use. It needs a .gguf or .litertlm file.")
        }
        return id
    }

    func file(_ id: String) -> URL { dir.appendingPathComponent(id) }
    private func part(_ id: String) -> URL { dir.appendingPathComponent(id + ".part") }
    private func resume(_ id: String) -> URL { dir.appendingPathComponent(id + ".resume") }
    private func sidecar(_ id: String) -> URL { dir.appendingPathComponent(id + ".json") }
    private func exists(_ u: URL) -> Bool { FileManager.default.fileExists(atPath: u.path) }
    private func size(_ u: URL) -> Int64 {
        ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? NSNumber)?.int64Value ?? 0
    }

    var freeSpace: Int64 {
        (try? dir.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage ?? 0
    }

    // MARK: list

    func list() async -> [Model] {
        let tasks = await session.allTasks
        return locked {
            let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
            return names.filter { $0.hasSuffix(".json") }.sorted().compactMap { name in
                guard var m = read(dir.appendingPathComponent(name)), let id = m["id"] as? String else { return nil }
                switch m["state"] as? String {
                case "downloading", "waiting":
                    if let task = tasks.first(where: { $0.taskDescription == id }) {
                        m["received"] = task.countOfBytesReceived
                    } else if !busy.contains(id) {
                        // Swiping Tolle away in the app switcher cancels downloads.
                        m = failed(id, "The download was interrupted. Tap Try again to continue.") ?? m
                    }
                case "checking":
                    if !busy.contains(id) { startCheck(id) }
                case "importing":
                    if busy.contains(id) { m["received"] = size(part(id)) }
                    else { m = failed(id, "The import was interrupted. Remove it and import the file again.") ?? m }
                case "ready":
                    if !exists(file(id)) { m = failed(id, "The model file is missing. Remove it and download it again.") ?? m }
                default: break
                }
                return m
            }
        }
    }

    func isReady(_ id: String) -> Bool {
        locked { read(sidecar(id))?["state"] as? String == "ready" && exists(file(id)) }
    }

    // MARK: download

    func download(_ details: Model, token: String?, wifiOnly: Bool) async throws {
        var m = details
        let id = try Self.check(m["id"] as? String ?? "")
        let state = locked { read(sidecar(id))?["state"] as? String }
        if let state, state != "error" { throw ModelError("This model is already on your device, or on its way.") }
        let bytes = (m["size"] as? NSNumber)?.int64Value ?? 0
        if bytes > 0 && freeSpace < bytes + spare {
            throw ModelError(String(format: "Not enough free storage: this model needs %.1f GB and you have %.1f GB.", Double(bytes + spare) / 1e9, Double(freeSpace) / 1e9))
        }
        guard var url = URL(string: m["url"] as? String ?? ""), url.scheme == "https" else {
            throw ModelError("Models can only be downloaded over a secure connection.")
        }
        let task: URLSessionDownloadTask
        if let data = try? Data(contentsOf: resume(id)) {
            task = session.downloadTask(withResumeData: data)
            try? FileManager.default.removeItem(at: resume(id))
        } else {
            if let token, !token.isEmpty { url = try await signed(url, token) }
            var request = URLRequest(url: url)
            request.allowsCellularAccess = !wifiOnly
            task = session.downloadTask(with: request)
        }
        if bytes > 0 { task.countOfBytesClientExpectsToReceive = bytes }
        task.taskDescription = id
        m["state"] = "downloading"
        m["received"] = 0
        m["error"] = nil
        locked { write(m) }
        task.resume()
    }

    /// With a token, ask Hugging Face for the real file address first, so the token is never sent anywhere else.
    private func signed(_ start: URL, _ token: String) async throws -> URL {
        final class NoRedirect: NSObject, URLSessionTaskDelegate {
            func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest: URLRequest) async -> URLRequest? { nil }
        }
        var url = start
        for _ in 0..<5 {
            guard url.scheme == "https" else { throw ModelError("Models can only be downloaded over a secure connection.") }
            guard url.host == "huggingface.co" else { return url }
            var request = URLRequest(url: url, timeoutInterval: 20)
            request.httpMethod = "HEAD"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let (_, response) = try await URLSession.shared.data(for: request, delegate: NoRedirect())
            guard let http = response as? HTTPURLResponse else { return url }
            if http.statusCode == 401 || http.statusCode == 403 { throw ModelError(Self.why(http.statusCode)) }
            guard (300..<400).contains(http.statusCode), let next = http.value(forHTTPHeaderField: "Location"),
                  let target = URL(string: next, relativeTo: url)?.absoluteURL else { return url }
            url = target
        }
        return url
    }

    private static func why(_ code: Int) -> String {
        switch code {
        case 401, 403: return "Hugging Face didn't allow this download. Some models need a free account: accept the licence on the model's page and add your access token."
        case 404: return "This file is no longer on Hugging Face."
        default: return "The download failed (\(code)). Check your connection and try again."
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let id = downloadTask.taskDescription, (try? Self.check(id)) != nil else { return }
        lock.lock(); defer { lock.unlock() }
        guard exists(sidecar(id)) else { return }       // removed meanwhile
        let code = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 200
        guard (200..<300).contains(code) else { _ = failed(id, Self.why(code)); return }
        do {
            try? FileManager.default.removeItem(at: part(id))
            try FileManager.default.moveItem(at: location, to: part(id))   // must happen before this returns
            if var m = read(sidecar(id)) { m["state"] = "checking"; write(m) }
            startCheck(id)
        } catch { _ = failed(id, "The model couldn't be saved. Check your free storage.") }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error, let id = task.taskDescription, (try? Self.check(id)) != nil else { return }
        lock.lock(); defer { lock.unlock() }
        guard exists(sidecar(id)) else { return }
        if let data = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data { try? data.write(to: resume(id)) }
        _ = failed(id, "The download was interrupted. Tap Try again to continue.")
    }

    func remove(_ id: String) async throws {
        _ = try Self.check(id)
        for task in await session.allTasks where task.taskDescription == id { task.cancel() }
        locked {
            for u in [sidecar(id), part(id), resume(id), file(id)] { try? FileManager.default.removeItem(at: u) }
        }
    }

    // MARK: import a file from the phone

    func importFile(_ source: URL) throws -> String {
        let name = source.lastPathComponent
        var id = name.replacingOccurrences(of: "[^A-Za-z0-9._-]+", with: "-", options: .regularExpression)
            .replacingOccurrences(of: "^[^A-Za-z0-9]+", with: "", options: .regularExpression)
        id = id.replacingOccurrences(of: "\\.gguf$", with: ".gguf", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: "\\.litertlm$", with: ".litertlm", options: [.regularExpression, .caseInsensitive])
        id = try Self.check(id)
        let access = source.startAccessingSecurityScopedResource()
        let bytes = Int64((try? source.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
        do {
            if locked({ exists(sidecar(id)) }) { throw ModelError("A model with this name is already on your device.") }
            if bytes > 0 && freeSpace < bytes + spare { throw ModelError("Not enough free storage to copy this model into Tolle.") }
        } catch {
            if access { source.stopAccessingSecurityScopedResource() }
            throw error
        }
        locked {
            write(["id": id, "name": source.deletingPathExtension().lastPathComponent, "size": bytes, "imported": true, "state": "importing"])
            busy.insert(id)
        }
        worker.async { [self] in
            defer { if access { source.stopAccessingSecurityScopedResource() } }
            var problem: Error?
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: nil) { url in
                do {
                    try? FileManager.default.removeItem(at: part(id))
                    try FileManager.default.copyItem(at: url, to: part(id))
                    try verify(id)
                } catch { problem = error }
            }
            locked {
                busy.remove(id)
                if let problem {
                    try? FileManager.default.removeItem(at: part(id))
                    _ = failed(id, problem.localizedDescription)
                }
            }
        }
        return id
    }

    // MARK: check a finished file

    private func startCheck(_ id: String) {
        guard busy.insert(id).inserted else { return }
        worker.async { [self] in
            do { try verify(id) } catch {
                locked {
                    try? FileManager.default.removeItem(at: part(id))
                    _ = failed(id, error.localizedDescription)
                }
            }
            locked { _ = busy.remove(id) }
        }
    }

    private func verify(_ id: String) throws {
        guard let m = locked({ read(sidecar(id)) }) else { return }
        let p = part(id)
        if !exists(p) && exists(file(id)) { finish(id, m); return }     // it was already moved into place
        let want = (m["size"] as? NSNumber)?.int64Value ?? 0
        if want > 0 && size(p) != want { throw ModelError("The file isn't complete. Please download it again.") }
        let magic = id.hasSuffix(".gguf") ? "GGUF" : "LITERTLM"
        let handle = try FileHandle(forReadingFrom: p)
        defer { try? handle.close() }
        guard let head = try handle.read(upToCount: magic.utf8.count), head == Data(magic.utf8) else {
            throw ModelError("This isn't a valid model file.")
        }
        if let sum = m["sha256"] as? String, !sum.isEmpty {
            try handle.seek(toOffset: 0)
            var hash = SHA256()
            while try autoreleasepool(invoking: {
                guard let block = try handle.read(upToCount: 1 << 22), !block.isEmpty else { return false }
                hash.update(data: block)
                return true
            }) {}
            let got = hash.finalize().map { String(format: "%02x", $0) }.joined()
            if got != sum.lowercased() { throw ModelError("The file was damaged on the way. Please download it again.") }
        }
        try locked {
            guard exists(sidecar(id)) else { try? FileManager.default.removeItem(at: p); return }
            try FileManager.default.moveItem(at: p, to: file(id))
            finish(id, m)
        }
    }

    private func finish(_ id: String, _ details: Model) {
        locked {
            var m = details
            m["state"] = "ready"
            m["url"] = nil
            m["error"] = nil
            m["size"] = size(file(id))
            write(m)
        }
    }

    // MARK: the .json beside each model

    private func locked<T>(_ work: () throws -> T) rethrows -> T {
        lock.lock(); defer { lock.unlock() }
        return try work()
    }

    private func failed(_ id: String, _ message: String) -> Model? {
        guard var m = read(sidecar(id)) else { return nil }
        m["state"] = "error"
        m["error"] = message
        write(m)
        return m
    }

    private func read(_ u: URL) -> Model? {
        guard let d = try? Data(contentsOf: u) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? Model
    }

    private func write(_ m: Model) {
        guard let id = m["id"] as? String, let d = try? JSONSerialization.data(withJSONObject: m) else { return }
        try? d.write(to: sidecar(id), options: .atomic)
    }
}
