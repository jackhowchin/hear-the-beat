import CoreHaptics
import Foundation
import UIKit

enum HapticEngineError: Error { case notRunning }

/// Thin wrapper around CHHapticEngine for the self-test and, later, the network client.
///
/// Timing design: a whole block is ONE pattern and ONE `start(atTime:)` call, so every beat after the
/// first sits on the haptic engine's own clock. The later network lane calls `play(pattern:...)` with a
/// pattern built by `PatternBuilder.pattern(fromAHAP:)` and uses the returned `StartRecord`
/// (engine time and uptime at the call) for clock mapping.
@MainActor
final class HapticEngine: ObservableObject {
    @Published private(set) var supportsHaptics: Bool
    @Published private(set) var isRunning = false
    @Published private(set) var isPlaying = false
    /// Human-readable engine state for the status line.
    @Published private(set) var statusText: String

    /// Called for every engine event worth showing in the on-screen log.
    var onEvent: ((String) -> Void)?
    /// The engine stopped or was reset (reason text), or came up again (nil). The network client reports it.
    var onEngineChange: ((String?) -> Void)?

    private var engine: CHHapticEngine?
    private var player: CHHapticAdvancedPatternPlayer?
    private var restartPending = false

    init() {
        let supported = CHHapticEngine.capabilitiesForHardware().supportsHaptics
        supportsHaptics = supported
        statusText = supported ? "Haptics supported. Engine not started." : Self.unsupportedText
    }

    static let unsupportedText = "This device reports no haptic hardware (the Simulator never has it). Pulses cannot be played here."

    /// Engine clock in seconds, nil when there is no engine.
    var engineTime: Double? { engine?.currentTime }

    /// Creates and starts the engine. Safe to call again.
    func start() {
        guard supportsHaptics else {
            log("Haptics not supported on this device.")
            return
        }
        if engine == nil {
            do {
                let e = try CHHapticEngine()
                e.playsHapticsOnly = true
                e.isAutoShutdownEnabled = false
                e.stoppedHandler = { [weak self] reason in
                    Task { @MainActor in self?.handleStopped(reason) }
                }
                e.resetHandler = { [weak self] in
                    Task { @MainActor in self?.handleReset() }
                }
                engine = e
            } catch {
                setStatus("Engine creation failed: \(error.localizedDescription)")
                return
            }
        }
        do {
            try engine?.start()
            isRunning = true
            setStatus("Engine running.")
            log("Engine started.")
            onEngineChange?(nil)
        } catch {
            isRunning = false
            setStatus("Engine failed to start: \(error.localizedDescription)")
            onEngineChange?(nil)
        }
    }

    // MARK: Network path: make the player and start it as two separate steps

    /// Both clocks read back to back: engine time in seconds and phone uptime in MILLISECONDS (the wire unit).
    func sampleClocks() -> (engineTimeS: Double, uptimeMs: Double)? {
        guard let engine else { return nil }
        let engineNow = engine.currentTime
        let uptimeMs = ProcessInfo.processInfo.systemUptime * 1000
        return (engineNow, uptimeMs)
    }

    /// Makes a player for `pattern` without starting it.
    func makePlayer(pattern: CHHapticPattern) throws -> CHHapticAdvancedPatternPlayer {
        guard let engine, isRunning else { throw HapticEngineError.notRunning }
        let p = try engine.makeAdvancedPlayer(with: pattern)
        p.completionHandler = { [weak self] error in
            Task { @MainActor in
                self?.isPlaying = false
                self?.log(error == nil ? "Pattern finished." : "Pattern ended with error: \(error!.localizedDescription)")
            }
        }
        return p
    }

    /// The ONE `start(atTime:)` call of a block. Any earlier player is stopped first.
    func startPlayer(_ p: CHHapticAdvancedPatternPlayer, atEngineTime time: Double) throws {
        stop()
        player = p
        try p.start(atTime: time)
        isPlaying = true
    }

    /// Plays `pattern` with one `start(atTime:)` call at engine time now + `lead`.
    /// Returns nil if the engine is unavailable. The record is built from the call site.
    @discardableResult
    func play(pattern: CHHapticPattern, style: PulseStyle, totalBeats: Int, leadInBeats: Int,
              ioi: Double, lead: Double = Config.startLeadSeconds) -> StartRecord? {
        guard let engine = prepared() else { return nil }
        do {
            stop()
            let p = try engine.makeAdvancedPlayer(with: pattern)
            p.completionHandler = { [weak self] error in
                Task { @MainActor in
                    self?.isPlaying = false
                    self?.log(error == nil ? "Pattern finished." : "Pattern ended with error: \(error!.localizedDescription)")
                }
            }
            player = p
            // Read both clocks back to back, then make the single start call.
            let engineNow = engine.currentTime
            let uptimeNow = ProcessInfo.processInfo.systemUptime
            try p.start(atTime: engineNow + lead)
            isPlaying = true
            return StartRecord(style: style, totalBeats: totalBeats, leadInBeats: leadInBeats, ioiSeconds: ioi,
                               engineTimeAtCall: engineNow, uptimeAtCall: uptimeNow, startLeadSeconds: lead,
                               wallClock: Date(), deviceDescription: Self.deviceDescription())
        } catch {
            log("Play failed: \(error.localizedDescription)")
            return nil
        }
    }

    func stop() {
        guard let p = player else { return }
        try? p.stop(atTime: CHHapticTimeImmediate)
        player = nil
        isPlaying = false
    }

    /// Call when the app returns to the foreground: the engine may have been stopped meanwhile.
    func restartIfNeeded() {
        guard supportsHaptics, !isRunning else { return }
        start()
    }

    /// Hardware identifier such as "iPhone15,4" (what `hello.model` carries).
    static func machineIdentifier() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafePointer(to: &info.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
        }
    }

    static func osDescription() -> String { "iOS \(UIDevice.current.systemVersion)" }

    static func deviceDescription() -> String { "\(machineIdentifier()) \(osDescription())" }

    // MARK: Private

    private func prepared() -> CHHapticEngine? {
        guard supportsHaptics else {
            log("Cannot play: no haptic hardware.")
            return nil
        }
        if engine == nil || !isRunning { start() }
        guard isRunning, let engine else {
            log("Cannot play: engine is not running.")
            return nil
        }
        return engine
    }

    private func handleStopped(_ reason: CHHapticEngine.StoppedReason) {
        isRunning = false
        isPlaying = false
        player = nil
        let text = Self.describe(reason)
        setStatus("Engine stopped: \(text)")
        log("Engine stopped: \(text). Restarting.")
        onEngineChange?(text)
        start()
    }

    private func handleReset() {
        isRunning = false
        isPlaying = false
        player = nil
        setStatus("Engine reset by the system. Restarting.")
        log("Engine reset. Restarting.")
        onEngineChange?("engine reset by the system")
        start()
    }

    private static func describe(_ reason: CHHapticEngine.StoppedReason) -> String {
        switch reason {
        case .audioSessionInterrupt: return "audio session interrupted"
        case .applicationSuspended: return "app suspended"
        case .idleTimeout: return "idle timeout"
        case .notifyWhenFinished: return "finished"
        case .engineDestroyed: return "engine destroyed"
        case .gameControllerDisconnect: return "game controller disconnected"
        case .systemError: return "system error"
        @unknown default: return "unknown reason (\(reason.rawValue))"
        }
    }

    private func setStatus(_ text: String) { statusText = text }
    private func log(_ text: String) { onEvent?(text) }
}
