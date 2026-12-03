import CoreHaptics
import Foundation

/// The pulse shapes the owner can compare through the jogging belt.
enum PulseStyle: String, CaseIterable, Identifiable {
    /// (a) Transient, intensity 1.0, sharpness 0.5.
    case transientMedium
    /// (b) Transient, intensity 1.0, sharpness 0.1.
    case transientSoft
    /// (c) Short continuous event, 60 ms, intensity 1.0, sharpness 0.2.
    case continuousShort
    /// (d) Two transients 80 ms apart.
    case doublePulse
    /// (e) The pre-flight shape as a beat pulse: continuous, 400 ms, intensity 1.0, sharpness 0.5.
    /// The only style felt clearly through the belt, so the study default.
    case longContinuous

    var id: String { rawValue }

    var label: String {
        switch self {
        case .transientMedium: return "A: transient, sharp 0.5"
        case .transientSoft: return "B: transient, sharp 0.1"
        case .continuousShort: return "C: continuous 60 ms"
        case .doublePulse: return "D: double pulse"
        case .longContinuous: return "E: long 400 ms (pre-flight shape)"
        }
    }

    /// Core Haptics events created per beat.
    var eventsPerBeat: Int { self == .doublePulse ? 2 : 1 }

    /// The length of the one continuous event per beat, nil for the transient styles.
    var continuousDurationSeconds: Double? {
        switch self {
        case .continuousShort: return Config.continuousDurationSeconds
        case .longContinuous: return Config.longPulseDurationSeconds
        case .transientMedium, .transientSoft, .doublePulse: return nil
        }
    }
}

enum PatternError: Error, Equatable, CustomStringConvertible {
    case invalidBeatCount
    case invalidInterval
    case continuousTooLong
    case invalidAHAP(String)
    case invalidRhythm(String)

    var description: String {
        switch self {
        case .invalidBeatCount: return "beat count must be at least 1"
        case .invalidInterval: return "interval must be greater than 0"
        case .continuousTooLong: return "a continuous event may not exceed 30 s"
        case .invalidAHAP(let why): return "invalid AHAP: \(why)"
        case .invalidRhythm(let why): return "invalid rhythm: \(why)"
        }
    }
}

/// Pure pattern construction. No engine and no hardware, so it is fully unit-testable.
enum PatternBuilder {
    typealias Dictionary = [CHHapticPattern.Key: Any]

    /// Nominal beat offsets in seconds from block start: k * ioi (multiplied, never accumulated).
    static func beatOffsets(count: Int, ioi: Double) -> [Double] {
        (0..<max(count, 0)).map { Double($0) * ioi }
    }

    /// AHAP-style dictionary with `beatCount` beats, `ioi` seconds apart, first beat at time 0.
    static func dictionary(style: PulseStyle, beatCount: Int, ioi: Double) throws -> Dictionary {
        guard beatCount >= 1 else { throw PatternError.invalidBeatCount }
        guard ioi > 0 else { throw PatternError.invalidInterval }
        if let length = style.continuousDurationSeconds, length > Config.maxContinuousEventSeconds {
            throw PatternError.continuousTooLong
        }
        var entries: [Any] = []
        for k in 0..<beatCount {
            let t = Double(k) * ioi
            switch style {
            case .transientMedium:
                entries.append(transient(at: t, intensity: Config.pulseIntensity, sharpness: Config.sharpnessMedium))
            case .transientSoft:
                entries.append(transient(at: t, intensity: Config.pulseIntensity, sharpness: Config.sharpnessSoft))
            case .continuousShort:
                entries.append(continuous(at: t, duration: Config.continuousDurationSeconds,
                                          intensity: Config.pulseIntensity, sharpness: Config.continuousSharpness))
            case .doublePulse:
                entries.append(transient(at: t, intensity: Config.pulseIntensity, sharpness: Config.doublePulseSharpness))
                entries.append(transient(at: t + Config.doublePulseGapSeconds, intensity: Config.pulseIntensity,
                                         sharpness: Config.doublePulseSharpness))
            case .longContinuous:
                entries.append(continuous(at: t, duration: Config.longPulseDurationSeconds,
                                          intensity: Config.longPulseIntensity, sharpness: Config.longPulseSharpness))
            }
        }
        return wrap(entries)
    }

    /// The rhythm demo (a feel test, never the study cue): `bars` of `Config.rhythmBeatsPerBar` beats, `ioi` seconds
    /// per beat, first beat at time 0. X = kick (one long pulse), D = double kick (two shorter pulses, half a beat
    /// apart), - = rest. Times are multiplied, never accumulated.
    static func rhythmDictionary(bars: [String], ioi: Double) throws -> Dictionary {
        guard ioi > 0 else { throw PatternError.invalidInterval }
        var entries: [Any] = []
        for (bar, text) in bars.enumerated() {
            guard text.count == Config.rhythmBeatsPerBar else {
                throw PatternError.invalidRhythm("bar \(bar + 1) needs \(Config.rhythmBeatsPerBar) symbols, it has \(text.count)")
            }
            for (slot, symbol) in text.enumerated() {
                let t = Double(bar * Config.rhythmBeatsPerBar + slot) * ioi
                switch symbol {
                case "X":
                    entries.append(continuous(at: t, duration: Config.longPulseDurationSeconds,
                                              intensity: Config.longPulseIntensity, sharpness: Config.longPulseSharpness))
                case "D":
                    entries.append(continuous(at: t, duration: Config.doubleKickPulseSeconds,
                                              intensity: Config.longPulseIntensity, sharpness: Config.longPulseSharpness))
                    entries.append(continuous(at: t + Config.doubleKickOffsetBeats * ioi, duration: Config.doubleKickPulseSeconds,
                                              intensity: Config.longPulseIntensity, sharpness: Config.longPulseSharpness))
                case "-":
                    break
                default:
                    throw PatternError.invalidRhythm("bar \(bar + 1) has the symbol \"\(symbol)\", use X, D or -")
                }
            }
        }
        guard !entries.isEmpty else { throw PatternError.invalidRhythm("the rhythm has no pulses") }
        return wrap(entries)
    }

    static func rhythmPattern(bars: [String], ioi: Double) throws -> CHHapticPattern {
        try CHHapticPattern(dictionary: rhythmDictionary(bars: bars, ioi: ioi))
    }

    /// One pre-flight pulse: a single strong continuous event, so a human can confirm it is felt.
    static func preflightDictionary() -> Dictionary {
        preflightDictionary(count: 1, spacingSeconds: 0)
    }

    /// `count` pre-flight pulses `spacingSeconds` apart (the laptop asks for three, 750 ms apart).
    static func preflightDictionary(count: Int, spacingSeconds: Double) -> Dictionary {
        wrap((0..<max(count, 1)).map { k in
            continuous(at: Double(k) * spacingSeconds, duration: Config.preflightDurationSeconds,
                       intensity: Config.preflightIntensity, sharpness: Config.preflightSharpness)
        })
    }

    static func preflightPattern(count: Int, spacingSeconds: Double) throws -> CHHapticPattern {
        try CHHapticPattern(dictionary: preflightDictionary(count: count, spacingSeconds: spacingSeconds))
    }

    static func pattern(style: PulseStyle, beatCount: Int, ioi: Double) throws -> CHHapticPattern {
        try CHHapticPattern(dictionary: dictionary(style: style, beatCount: beatCount, ioi: ioi))
    }

    static func preflightPattern() throws -> CHHapticPattern {
        try CHHapticPattern(dictionary: preflightDictionary())
    }

    /// Loads an AHAP JSON string (Apple's file format) into a pattern.
    static func pattern(fromAHAP json: String) throws -> CHHapticPattern {
        guard let data = json.data(using: .utf8) else { throw PatternError.invalidAHAP("not UTF-8") }
        let object: Any
        do {
            object = try JSONSerialization.jsonObject(with: data)
        } catch {
            throw PatternError.invalidAHAP("not valid JSON")
        }
        guard let top = object as? [String: Any] else { throw PatternError.invalidAHAP("top level must be an object") }
        return try pattern(fromAHAPObject: top)
    }

    /// The entry point for a pattern received from the laptop: the wire carries the AHAP as a JSON OBJECT
    /// (`block_pattern.ahap`), already parsed, not as a string. String keys are mapped to Core Haptics keys.
    static func pattern(fromAHAPObject object: [String: Any]) throws -> CHHapticPattern {
        guard let converted = convert(object) as? Dictionary else {
            throw PatternError.invalidAHAP("top level must be an object")
        }
        return try CHHapticPattern(dictionary: converted)
    }

    // MARK: Private

    private static func transient(at time: Double, intensity: Double, sharpness: Double) -> Any {
        let event: Dictionary = [
            .eventType: CHHapticEvent.EventType.hapticTransient.rawValue,
            .time: time,
            .eventParameters: parameters(intensity: intensity, sharpness: sharpness),
        ]
        return [CHHapticPattern.Key.event: event] as Dictionary
    }

    private static func continuous(at time: Double, duration: Double, intensity: Double, sharpness: Double) -> Any {
        let event: Dictionary = [
            .eventType: CHHapticEvent.EventType.hapticContinuous.rawValue,
            .time: time,
            .eventDuration: duration,
            .eventParameters: parameters(intensity: intensity, sharpness: sharpness),
        ]
        return [CHHapticPattern.Key.event: event] as Dictionary
    }

    private static func parameters(intensity: Double, sharpness: Double) -> [Any] {
        [
            [CHHapticPattern.Key.parameterID: CHHapticEvent.ParameterID.hapticIntensity.rawValue,
             .parameterValue: intensity] as Dictionary,
            [CHHapticPattern.Key.parameterID: CHHapticEvent.ParameterID.hapticSharpness.rawValue,
             .parameterValue: sharpness] as Dictionary,
        ]
    }

    private static func wrap(_ entries: [Any]) -> Dictionary {
        [.version: Config.ahapVersion, .pattern: entries]
    }

    /// Recursively turns string keys (JSON) into CHHapticPattern.Key keys.
    private static func convert(_ value: Any) -> Any {
        if let dict = value as? [String: Any] {
            var out: Dictionary = [:]
            for (key, inner) in dict { out[CHHapticPattern.Key(rawValue: key)] = convert(inner) }
            return out
        }
        if let array = value as? [Any] { return array.map(convert) }
        return value
    }
}
