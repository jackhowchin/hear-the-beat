import CoreHaptics
import Foundation
import SwiftUI
import UIKit

@MainActor
final class AppModel: ObservableObject {
    @Published var style: PulseStyle = Config.defaultStyle
    @Published private(set) var logText = ""
    /// Laptop address and port, remembered between launches.
    @Published var host: String
    @Published var portText: String
    @Published private(set) var link = ClientState()
    let haptics = HapticEngine()
    private let client: HapticClient

    private var logLines: [String] = []
    private static let timeFormat: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss.SSS"
        return f
    }()
    private static let fileStamp: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd_HHmmss"
        return f
    }()

    init() {
        let defaults = UserDefaults.standard
        host = defaults.string(forKey: Config.hostDefaultsKey) ?? ""
        let savedPort = defaults.integer(forKey: Config.portDefaultsKey)
        portText = String(savedPort > 0 ? savedPort : Config.defaultPort)
        let engine = haptics
        client = HapticClient(backend: EngineBackend(engine: engine), transport: WebSocketTransport(),
                              model: HapticEngine.machineIdentifier(), os: HapticEngine.osDescription(),
                              appVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?")
        haptics.onEvent = { [weak self] text in self?.log(text) }
        haptics.onEngineChange = { [weak self] reason in self?.client.engineChanged(stoppedReason: reason) }
        client.onState = { [weak self] state in self?.link = state }
        client.onLog = { [weak self] text in self?.log(text) }
    }

    /// Connect to the laptop (a hub on the same network). The address and port are saved.
    func connect() {
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let port = Int(portText.trimmingCharacters(in: .whitespaces)), (1...65535).contains(port),
              let url = URL(string: "ws://\(trimmed):\(port)\(Config.wsPath)") else {
            log("Enter the laptop address (for example 192.168.1.20) and a port (for example \(Config.defaultPort)).")
            return
        }
        UserDefaults.standard.set(trimmed, forKey: Config.hostDefaultsKey)
        UserDefaults.standard.set(port, forKey: Config.portDefaultsKey)
        log("Connecting to \(url.absoluteString)")
        client.connect(url: url)
    }

    func disconnect() {
        client.disconnect()
        log("Disconnected from the laptop.")
    }

    func onForegroundChange(_ active: Bool) {
        client.setForeground(active)
    }

    /// Called once the UI is up. Keeps the screen awake and starts the engine.
    func onAppear() {
        UIApplication.shared.isIdleTimerDisabled = true
        log("Screen stays awake while BeatPulse is in the foreground.")
        haptics.start()
        if !host.isEmpty { connect() }
    }

    func onBecameActive() {
        UIApplication.shared.isIdleTimerDisabled = true
        haptics.restartIfNeeded()
    }

    func preflightPulse() {
        do {
            let pattern = try PatternBuilder.preflightPattern()
            if haptics.play(pattern: pattern, style: .continuousShort, totalBeats: 1, leadInBeats: 0,
                            ioi: Config.ioiSeconds) != nil {
                log("Pre-flight pulse sent (\(Config.preflightDurationSeconds) s). Did you feel it?")
            }
        } catch { log("Pre-flight failed: \(error)") }
    }

    func singlePulse() {
        runBlock(beats: 1, leadIn: 0, writeCSV: false)
    }

    func selfTest() {
        runBlock(beats: Config.selfTestBeatCount + Config.leadInBeats, leadIn: Config.leadInBeats, writeCSV: true)
    }

    /// A 30 s rhythm at the study tempo with a double kick and a break now and then. A feel test only.
    func rhythmDemo() {
        do {
            let bars = Config.rhythmDemoBars
            let pattern = try PatternBuilder.rhythmPattern(bars: bars, ioi: Config.ioiSeconds)
            guard let record = haptics.play(pattern: pattern, style: .longContinuous, totalBeats: Config.rhythmDemoBeatCount,
                                            leadInBeats: 0, ioi: Config.ioiSeconds) else { return }
            log(record.summaryLine)
            log("Rhythm demo, \(Int(Config.rhythmDemoSeconds)) s at \(Config.beatsPerMinute) BPM: "
                + bars.joined(separator: " ") + "  (X kick, D double kick, - rest)")
        } catch { log("Could not build the rhythm demo: \(error)") }
    }

    func stop() {
        haptics.stop()
        log("Stopped.")
    }

    // MARK: Private

    private func runBlock(beats: Int, leadIn: Int, writeCSV: Bool) {
        do {
            let pattern = try PatternBuilder.pattern(style: style, beatCount: beats, ioi: Config.ioiSeconds)
            guard let record = haptics.play(pattern: pattern, style: style, totalBeats: beats,
                                            leadInBeats: leadIn, ioi: Config.ioiSeconds) else { return }
            log(record.summaryLine)
            if leadIn > 0 { log("Beats 0 to \(leadIn - 1) are lead-in (flagged is_lead_in=1 in the CSV).") }
            if writeCSV { saveCSV(record) }
        } catch { log("Could not build pattern: \(error)") }
    }

    private func saveCSV(_ record: StartRecord) {
        let name = Config.csvFilePrefix + Self.fileStamp.string(from: record.wallClock) + ".csv"
        do {
            let dir = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true)
            let url = dir.appendingPathComponent(name)
            try record.csv().write(to: url, atomically: true, encoding: .utf8)
            log("Wrote \(name) (Files app > On My iPhone > BeatPulse).")
        } catch { log("CSV write failed: \(error.localizedDescription)") }
    }

    private func log(_ text: String) {
        logLines.append("\(Self.timeFormat.string(from: Date()))  \(text)")
        if logLines.count > Config.logMaxLines { logLines.removeFirst(logLines.count - Config.logMaxLines) }
        logText = logLines.joined(separator: "\n")
    }
}
