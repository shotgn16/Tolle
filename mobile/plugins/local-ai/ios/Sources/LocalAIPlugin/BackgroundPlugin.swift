import Capacitor
import UIKit

/// Asks iOS for the time it gives an app to finish its work after you leave it (about 30 seconds).
/// The app side is web/core/background.js; Android's version keeps going for longer.
@objc(BackgroundPlugin)
public class BackgroundPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BackgroundPlugin"
    public let jsName = "TolleBackground"
    public let pluginMethods: [CAPPluginMethod] = ["start", "stop", "sleep"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private var working = false                       // only used on the main thread
    private var task = UIBackgroundTaskIdentifier.invalid

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(leaving), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(returning), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc private func leaving() {
        guard working, task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "Tolle") { [weak self] in self?.finish() }
    }

    @objc private func returning() { finish() }

    private func finish() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.working = true
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.working = false
            self.finish()
            call.resolve()
        }
    }

    @objc func sleep(_ call: CAPPluginCall) {
        let ms = max(0, call.getInt("ms") ?? 0)
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms)) { call.resolve() }
    }
}
