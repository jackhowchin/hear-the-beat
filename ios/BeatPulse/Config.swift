import Foundation

/// Every tunable of the BeatPulse app lives here. No magic numbers elsewhere.
enum Config {
    // Beat schedule
    /// Inter-onset interval: 80 BPM.
    static let ioiSeconds: Double = 0.75
    /// Beats in one self-test block (about 3 minutes at 750 ms).
    static let selfTestBeatCount: Int = 240
    /// Extra beats played before the counted block. Flagged "lead_in" in the log and CSV.
    static let leadInBeats: Int = 8

    // Start timing
    /// Seconds between the start call and the first event, so the engine has time to prepare.
    static let startLeadSeconds: Double = 0.25

    // Pulse parameters (shared by the styles)
    static let pulseIntensity: Double = 1.0
    static let sharpnessMedium: Double = 0.5
    static let sharpnessSoft: Double = 0.1
    /// Style (c): a short continuous event.
    static let continuousDurationSeconds: Double = 0.06
    static let continuousSharpness: Double = 0.2
    /// Style (d): two transients, this far apart.
    static let doublePulseGapSeconds: Double = 0.08
    static let doublePulseSharpness: Double = 0.5
    /// Core Haptics caps one HapticContinuous event at 30 s. Never build a longer one.
    static let maxContinuousEventSeconds: Double = 30.0

    // Pre-flight pulse (human confirms the phone is actually vibrating)
    static let preflightDurationSeconds: Double = 0.4
    static let preflightIntensity: Double = 1.0
    static let preflightSharpness: Double = 0.5

    // Style (e): the long pulse. The belt test of 2 Dec found that only the pre-flight shape was felt clearly
    // (styles a to c are too short and too thin), so this is the pre-flight shape as a beat pulse. It mirrors
    // `haptic.pulseKind`, `pulseDurationMs`, `pulseIntensity` and `pulseSharpness` in src/shared/config/index.ts,
    // which a fixture test compares.
    static let longPulseDurationSeconds: Double = 0.4
    static let longPulseIntensity: Double = 1.0
    static let longPulseSharpness: Double = 0.5

    // Rhythm demo: a FEEL TEST inside this app only. The study cue is a steady beat, not this.
    // One string per bar of `rhythmBeatsPerBar` beats. X = kick (one long pulse), D = double kick (two
    // shorter pulses), - = rest. Ten bars of four beats at 750 ms are 30 s. A deviation every third bar.
    static let rhythmDemoBars: [String] = [
        "XXXX", "XXXX", "XXXX", "XXXD",
        "XXXX", "XXXX", "XX--", "XXXX",
        "XXXX", "XXXD",
    ]
    static let rhythmBeatsPerBar: Int = 4
    /// A double kick is two pulses this long, so a gap stays between them at 80 BPM (a 400 ms pulse would not fit).
    static let doubleKickPulseSeconds: Double = 0.25
    /// The second pulse of a double kick starts this many beats after the first (half a beat).
    static let doubleKickOffsetBeats: Double = 0.5
    static var rhythmDemoBeatCount: Int { rhythmDemoBars.count * rhythmBeatsPerBar }
    static var rhythmDemoSeconds: Double { Double(rhythmDemoBeatCount) * ioiSeconds }
    static var beatsPerMinute: Int { Int((60.0 / ioiSeconds).rounded()) }

    // AHAP format
    static let ahapVersion: Double = 1.0

    // Default style in the picker
    static let defaultStyle: PulseStyle = .longContinuous

    // Network client (stage 2). The first three mirror src/shared/config/index.ts; a fixture test compares them.
    /// `network.protocolVersion`.
    static let protocolVersion: Int = 2
    /// `haptic.minStartLeadMs`: a `block_pattern` whose start is nearer than this is answered "late".
    static let minStartLeadMs: Double = 500
    /// `haptic.heartbeatIntervalMs`, in seconds.
    static let heartbeatIntervalSeconds: Double = 1.0
    /// The phone pings the laptop every this many heartbeats, only to show the last RTT on screen.
    static let statusPingEveryHeartbeats: Int = 2
    /// Wait before reconnecting after the socket closed.
    static let reconnectDelaySeconds: Double = 2.0
    static let defaultPort: Int = 8080
    /// `network.wsPath`.
    static let wsPath = "/ws"
    static let clientKind = "ios-native"
    static let hostDefaultsKey = "laptop_host"
    static let portDefaultsKey = "laptop_port"
    /// Pre-flight pulses requested by the laptop are played this long after the request arrives.
    static let preflightStartDelaySeconds: Double = 0.05

    // Files and UI
    static let csvFilePrefix = "BeatPulse_selftest_"
    static let logMaxLines = 400
}
