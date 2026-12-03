import Foundation

// Headless stand-in for the phone, for the protocol check on the Mac. It compiles the app's own protocol
// files (Protocol.swift, HapticClient.swift, WebSocketTransport.swift, Config.swift, PatternBuilder.swift) and
// replaces only the haptic hardware with a simulated engine. It speaks to the hub over a real
// URLSessionWebSocketTask. It proves the wire protocol, the unit handling and the start arithmetic; it does
// not prove the Taptic Engine (nothing here can). See ios/README.md, "Headless protocol check".
//
//   headless-phone <host> <port> <seconds to stay connected>

@MainActor
final class SimPlayer: HapticPreparedPlayer {
    let backend: SimBackend
    init(backend: SimBackend) { self.backend = backend }
    func start(atEngineTime: Double) throws {
        backend.startCalls += 1
        print("SIM start(atTime:) call #\(backend.startCalls) engine time now \(backend.engineNow()) for \(atEngineTime)")
    }
}

@MainActor
final class SimBackend: HapticBackend {
    var supportsHaptics = true
    var engineRunning = true
    var startCalls = 0
    /// Simulated engine clock: seconds, a fixed offset from the uptime clock, as on a real phone they differ.
    func engineNow() -> Double { ProcessInfo.processInfo.systemUptime - 7_000.0 }
    func sampleClocks() -> (engineTimeS: Double, uptimeMs: Double)? {
        let e = engineNow()
        return (e, ProcessInfo.processInfo.systemUptime * 1000)
    }
    func makePlayer(ahap: [String: Any]) throws -> HapticPreparedPlayer {
        // The real conversion to Core Haptics is exercised on the Simulator by the XCTest suite.
        _ = try PatternBuilder.pattern(fromAHAPObject: ahap)
        return SimPlayer(backend: self)
    }
    func playPreflight(count: Int, spacingMs: Double) throws { print("SIM preflight \(count) pulses \(spacingMs) ms apart") }
    func stopPlayback() { print("SIM stop") }
}

setvbuf(stdout, nil, _IOLBF, 0)
let args = CommandLine.arguments
guard args.count >= 4, let port = Int(args[2]), let seconds = Double(args[3]),
      let url = URL(string: "ws://\(args[1]):\(port)/ws") else {
    print("usage: headless-phone <host> <port> <seconds>")
    exit(2)
}

Task { @MainActor in
    let backend = SimBackend()
    let client = HapticClient(backend: backend, transport: WebSocketTransport(), model: "Mac-headless", os: "macOS", appVersion: "headless")
    client.onLog = { print("LOG \($0)") }
    client.onState = { print("STATE connected=\($0.connected) welcomed=\($0.welcomed) armed=\($0.armed) rtt=\($0.lastRttMs.map { String(format: "%.2f", $0) } ?? "n/a") block=\($0.lastBlock ?? "-")") }
    client.connect(url: url)
    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    print("SIM done, start calls: \(backend.startCalls)")
    exit(0)
}
RunLoop.main.run()
