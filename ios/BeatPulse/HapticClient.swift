import Foundation

/// What the client needs from the haptic hardware side. The real one wraps `HapticEngine` (`EngineBackend`);
/// the tests use a stand-in, so the whole protocol logic runs without a Taptic Engine.
@MainActor
protocol HapticBackend: AnyObject {
    var supportsHaptics: Bool { get }
    var engineRunning: Bool { get }
    /// `engine.currentTime` and the phone uptime in ms, read back to back. nil when there is no engine.
    func sampleClocks() -> (engineTimeS: Double, uptimeMs: Double)?
    /// Parses the AHAP object and makes the player. Does NOT start it.
    func makePlayer(ahap: [String: Any]) throws -> HapticPreparedPlayer
    /// Plays `count` strong pulses `spacingMs` apart, starting almost at once. Throws when it cannot.
    func playPreflight(count: Int, spacingMs: Double) throws
    func stopPlayback()
}

@MainActor
protocol HapticPreparedPlayer: AnyObject {
    /// The ONE start call of a block, for an absolute engine time.
    func start(atEngineTime: Double) throws
}

/// A text WebSocket as the client sees it. Callbacks arrive on the main thread.
@MainActor
protocol ClientTransport: AnyObject {
    var onOpen: (() -> Void)? { get set }
    var onClose: ((String) -> Void)? { get set }
    /// Text frame plus the phone uptime (ms) read at the earliest point the frame was in our hands.
    var onText: ((String, Double) -> Void)? { get set }
    func connect(url: URL)
    func send(_ text: String)
    func close()
}

/// What the screen shows.
struct ClientState: Equatable {
    var connected = false
    var welcomed = false
    var armed = false
    var engineRunning = false
    var lastRttMs: Double?
    var lastBlock: String?
    var lastStart: String?
    var message = "Not connected."
}

/// The protocol logic of the phone side: hello, arm, sync, pattern, heartbeat, pre-flight. No URLSession and no
/// CoreHaptics in here, only the two protocols above, so it is tested directly.
///
/// Start order for a `block_pattern` (docs/contracts.md "Haptic start order and sign"):
///  1. make the player (not started), 2. read engine time and uptime back to back, 3. if the requested start is
///  less than `minStartLeadMs` ahead, answer `pattern_ready {ok: false, error: "late"}` and start nothing,
///  4. otherwise make the ONE `start(atTime:)` call for engine time = engineNow + (start_at - uptimeNow), then
///  5. send `pattern_ready` ok and `pattern_started` at once. The replies go out after the call returns so that
///  a start that throws is reported as `pattern_ready {ok: false}` and never as a false ok. Both sends only enqueue
///  and keep their order on the wire.
@MainActor
final class HapticClient {
    private(set) var state = ClientState() { didSet { if state != oldValue { onState?(state) } } }
    var onState: ((ClientState) -> Void)?
    /// Free-text lines for the on-screen log.
    var onLog: ((String) -> Void)?

    private let backend: HapticBackend
    private let transport: ClientTransport
    private let uptimeMs: () -> Double
    private let model: String
    private let os: String
    private let appVersion: String
    private let minStartLeadMs: Double

    private var heartbeatN = 0
    private var pingId = 0
    private var pingSentAt: [Int: Double] = [:]
    private var foreground = true
    private var current: (block: String, attempt: Int)?
    private var timer: Timer?
    private var wanted: URL?
    private var reconnectTimer: Timer?

    init(backend: HapticBackend, transport: ClientTransport, model: String, os: String, appVersion: String,
         minStartLeadMs: Double = Config.minStartLeadMs,
         uptimeMs: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime * 1000 }) {
        self.backend = backend
        self.transport = transport
        self.model = model
        self.os = os
        self.appVersion = appVersion
        self.minStartLeadMs = minStartLeadMs
        self.uptimeMs = uptimeMs
        transport.onOpen = { [weak self] in self?.handleOpen() }
        transport.onClose = { [weak self] why in self?.handleClose(why) }
        transport.onText = { [weak self] text, at in self?.handleText(text, receivedAtUptimeMs: at) }
    }

    // MARK: Control from the app

    func connect(url: URL) {
        wanted = url
        reconnectTimer?.invalidate()
        state.message = "Connecting to \(url.host ?? "?")..."
        transport.connect(url: url)
    }

    func disconnect() {
        wanted = nil
        reconnectTimer?.invalidate()
        timer?.invalidate()
        transport.close()
        state = ClientState(message: "Disconnected.")
    }

    func setForeground(_ isForeground: Bool) {
        foreground = isForeground
        sendArm()
    }

    /// The engine started, stopped or was reset: re-announce. `reason` set means it stopped.
    func engineChanged(stoppedReason: String?) {
        if let reason = stoppedReason {
            send(.engineStopped(reason: reason, block: current?.block, attempt: current?.attempt))
            current = nil
        }
        sendArm()
    }

    // MARK: Sending

    private var armedNow: Bool { backend.engineRunning && foreground }

    func sendArm() {
        let running = backend.engineRunning
        state.armed = armedNow
        state.engineRunning = running
        send(.arm(armed: armedNow, engineRunning: running))
    }

    func sendHeartbeat() {
        heartbeatN += 1
        send(.heartbeat(n: heartbeatN, tClientMs: uptimeMs(), armed: armedNow, engineRunning: backend.engineRunning))
        if Config.statusPingEveryHeartbeats > 0, heartbeatN % Config.statusPingEveryHeartbeats == 0 { sendStatusPing() }
    }

    private func sendStatusPing() {
        pingId += 1
        let now = uptimeMs()
        pingSentAt[pingId] = now
        if pingSentAt.count > 20 { pingSentAt = pingSentAt.filter { $0.key > pingId - 10 } }
        send(.syncPing(id: pingId, tSendMs: now))
    }

    private func send(_ message: HapticMessage) {
        guard state.connected else { return }
        do { transport.send(try message.encodedText()) } catch { onLog?("Could not encode \(message): \(error)") }
    }

    // MARK: Transport events

    private func handleOpen() {
        state.connected = true
        state.welcomed = false
        state.message = "Connected. Waiting for the laptop."
        send(.hello(client: Config.clientKind, model: model, os: os, appVersion: appVersion, protocolVersion: Config.protocolVersion))
        sendArm()
        timer?.invalidate()
        let t = Timer.scheduledTimer(withTimeInterval: Config.heartbeatIntervalSeconds, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.sendHeartbeat() }
        }
        timer = t
    }

    private func handleClose(_ why: String) {
        timer?.invalidate()
        state.connected = false
        state.welcomed = false
        state.armed = false
        state.message = "Link closed: \(why)"
        onLog?("Link closed: \(why)")
        guard let url = wanted else { return }
        reconnectTimer?.invalidate()
        reconnectTimer = Timer.scheduledTimer(withTimeInterval: Config.reconnectDelaySeconds, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.wanted != nil, !self.state.connected else { return }
                self.transport.connect(url: url)
            }
        }
    }

    // MARK: Messages from the laptop

    func handleText(_ text: String, receivedAtUptimeMs: Double) {
        let message: HapticMessage
        do { message = try HapticMessage.decode(text) } catch {
            onLog?("Ignored a frame that is not a protocol message: \(error)")
            return
        }
        switch message {
        case let .welcome(version, ok, error):
            state.welcomed = ok
            state.message = ok ? "Connected to the laptop (protocol \(version))." : "Laptop refused us: \(error ?? "unknown")"
            if !ok { onLog?("Welcome ok=false: \(error ?? "")") }
        case let .syncPing(id, tSendMs):
            // t1 is the receive stamp from the earliest point, t2 is read now, as late as possible before the send.
            send(.syncPong(id: id, tPingSendMs: tSendMs, tRecvMs: receivedAtUptimeMs, tSendMs: uptimeMs()))
        case let .syncPong(id, tPingSendMs, tRecvMs, tSendMs):
            if let t0 = pingSentAt.removeValue(forKey: id), tPingSendMs == t0 {
                // The laptop's t1 and t2 are on its own clock, so the round trip is (t3 - t0) - (t2 - t1).
                state.lastRttMs = (receivedAtUptimeMs - t0) - (tSendMs - tRecvMs)
            }
        case let .blockPattern(block, attempt, ahap, startAt, eventCount):
            handleBlockPattern(block: block, attempt: attempt, ahap: ahap, startAtClientMs: startAt, eventCount: eventCount)
        case let .stopPattern(block, attempt):
            backend.stopPlayback()
            if current?.block == block, current?.attempt == attempt { current = nil }
            state.lastBlock = "\(block) attempt \(attempt): stopped by the laptop"
        case let .preflightPulse(id, count, spacingMs):
            handlePreflight(id: id, count: count, spacingMs: spacingMs)
        case .schedule:
            onLog?("Ignored `schedule` (Android backup only).")
        case .hello, .arm, .patternReady, .patternStarted, .engineStopped, .heartbeat, .preflightResult, .fired:
            onLog?("Ignored a phone-to-laptop message that arrived from the laptop.")
        }
    }

    private func handleBlockPattern(block: String, attempt: Int, ahap: JSONValue, startAtClientMs: Double, eventCount: Int) {
        func refuse(_ why: String) {
            state.lastBlock = "\(block) attempt \(attempt): refused (\(why))"
            onLog?("Pattern \(block) refused: \(why)")
            send(.patternReady(block: block, attempt: attempt, ok: false, error: why))
        }
        guard ahap.patternEventCount == eventCount else { return refuse("event_count mismatch") }
        guard backend.engineRunning else { return refuse("engine not running") }
        guard let object = ahap.objectValue else { return refuse("ahap is not an object") }
        let player: HapticPreparedPlayer
        do { player = try backend.makePlayer(ahap: object) } catch { return refuse("pattern rejected: \(error)") }
        guard let sample = backend.sampleClocks() else { return refuse("no engine clock") }

        let leadMs = startAtClientMs - sample.uptimeMs
        guard leadMs >= minStartLeadMs else {
            state.lastBlock = "\(block) attempt \(attempt): late (lead \(String(format: "%.0f", leadMs)) ms)"
            onLog?("Pattern \(block) late: lead \(String(format: "%.1f", leadMs)) ms is below \(minStartLeadMs) ms. Nothing started.")
            send(.patternReady(block: block, attempt: attempt, ok: false, error: "late"))
            return
        }
        let engineStartAt = sample.engineTimeS + leadMs / 1000
        do { try player.start(atEngineTime: engineStartAt) } catch { return refuse("start failed: \(error)") }

        current = (block, attempt)
        send(.patternReady(block: block, attempt: attempt, ok: true, error: nil))
        send(.patternStarted(block: block, attempt: attempt, engineTimeS: sample.engineTimeS, engineStartAtS: engineStartAt,
                             uptimeMs: sample.uptimeMs, requestedStartMs: startAtClientMs))
        state.lastBlock = "\(block) attempt \(attempt): started"
        state.lastStart = "requested \(String(format: "%.1f", startAtClientMs)) ms, lead \(String(format: "%.1f", leadMs)) ms, engine start \(String(format: "%.4f", engineStartAt)) s"
        onLog?("Pattern \(block) started: \(state.lastStart ?? "")")
    }

    private func handlePreflight(id: Int, count: Int, spacingMs: Double) {
        do {
            try backend.playPreflight(count: count, spacingMs: spacingMs)
            send(.preflightResult(id: id, played: true, engineRunning: backend.engineRunning, error: nil))
            onLog?("Pre-flight \(id): \(count) pulses requested by the laptop.")
        } catch {
            send(.preflightResult(id: id, played: false, engineRunning: backend.engineRunning, error: "\(error)"))
            onLog?("Pre-flight \(id) failed: \(error)")
        }
    }
}
