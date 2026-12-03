import Foundation

/// Plain `ws://` client on `URLSessionWebSocketTask`. All callbacks are delivered on the main queue. The uptime
/// stamp for each text frame is read at the first line of the receive handler, which is the earliest point the
/// frame is in our hands. If the S1-iOS run shows RTT inflation here, switch to `NWConnection`
/// (docs/01_engineering_plan.md section 5b).
@MainActor
final class WebSocketTransport: NSObject, ClientTransport, URLSessionWebSocketDelegate {
    var onOpen: (() -> Void)?
    var onClose: ((String) -> Void)?
    var onText: ((String, Double) -> Void)?

    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var generation = 0

    func connect(url: URL) {
        close()
        generation += 1
        let gen = generation
        let s = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
        session = s
        let t = s.webSocketTask(with: url)
        task = t
        t.resume()
        receive(on: t, generation: gen)
    }

    func send(_ text: String) {
        task?.send(.string(text)) { [weak self] error in
            if let error { Task { @MainActor in self?.fail("send failed: \(error.localizedDescription)") } }
        }
    }

    func close() {
        generation += 1
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
    }

    private func receive(on t: URLSessionWebSocketTask, generation gen: Int) {
        t.receive { [weak self] result in
            // First statement on purpose: this is the receive stamp.
            let stamp = ProcessInfo.processInfo.systemUptime * 1000
            Task { @MainActor in
                guard let self, self.generation == gen else { return }
                switch result {
                case .failure(let error):
                    self.fail("receive failed: \(error.localizedDescription)")
                case .success(let message):
                    if case .string(let text) = message { self.onText?(text, stamp) }
                    self.receive(on: t, generation: gen)
                }
            }
        }
    }

    private func fail(_ why: String) {
        guard task != nil else { return }
        let cb = onClose
        generation += 1
        task?.cancel()
        task = nil
        session?.invalidateAndCancel()
        session = nil
        cb?(why)
    }

    // MARK: URLSessionWebSocketDelegate (queue: main)

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didOpenWithProtocol protocol: String?) {
        Task { @MainActor in if self.task === webSocketTask { self.onOpen?() } }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        Task { @MainActor in if self.task === webSocketTask { self.fail("closed by the laptop (code \(closeCode.rawValue))") } }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error else { return }
        Task { @MainActor in if self.task === task { self.fail(error.localizedDescription) } }
    }
}
