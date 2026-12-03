import CoreHaptics
import Foundation

/// The real `HapticBackend`: the Taptic Engine through `HapticEngine`.
@MainActor
final class EngineBackend: HapticBackend {
    private let engine: HapticEngine
    init(engine: HapticEngine) { self.engine = engine }

    var supportsHaptics: Bool { engine.supportsHaptics }
    var engineRunning: Bool { engine.isRunning }

    func sampleClocks() -> (engineTimeS: Double, uptimeMs: Double)? { engine.sampleClocks() }

    func makePlayer(ahap: [String: Any]) throws -> HapticPreparedPlayer {
        let pattern = try PatternBuilder.pattern(fromAHAPObject: ahap)
        let player = try engine.makePlayer(pattern: pattern)
        return Prepared(engine: engine, player: player)
    }

    func playPreflight(count: Int, spacingMs: Double) throws {
        guard let sample = engine.sampleClocks(), engine.isRunning else { throw HapticEngineError.notRunning }
        let pattern = try PatternBuilder.preflightPattern(count: count, spacingSeconds: spacingMs / 1000)
        let player = try engine.makePlayer(pattern: pattern)
        try engine.startPlayer(player, atEngineTime: sample.engineTimeS + Config.preflightStartDelaySeconds)
    }

    func stopPlayback() { engine.stop() }

    @MainActor private final class Prepared: HapticPreparedPlayer {
        let engine: HapticEngine
        let player: CHHapticAdvancedPatternPlayer
        init(engine: HapticEngine, player: CHHapticAdvancedPatternPlayer) { self.engine = engine; self.player = player }
        func start(atEngineTime: Double) throws { try engine.startPlayer(player, atEngineTime: atEngineTime) }
    }
}
