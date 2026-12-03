import Foundation

/// What was known at the moment the pattern start call was made.
/// The later network lane stores the same fields next to its clock-sync data.
struct StartRecord: Equatable {
    var style: PulseStyle
    /// All beats in the pattern, lead-in included.
    var totalBeats: Int
    var leadInBeats: Int
    var ioiSeconds: Double
    /// `CHHapticEngine.currentTime` read just before the start call.
    var engineTimeAtCall: Double
    /// `ProcessInfo.systemUptime` read right after the engine time, same call site. SECONDS here, as the CSV and
    /// the self-test use. The wire (`uptime_ms`) is MILLISECONDS: use `uptimeMsAtCall` for anything sent.
    var uptimeAtCall: Double
    /// Lead given to the engine: the first event is at engineTimeAtCall + startLeadSeconds.
    var startLeadSeconds: Double
    var wallClock: Date
    var deviceDescription: String

    /// The same instants in the wire unit (milliseconds), for `pattern_started.uptime_ms` and friends.
    var uptimeMsAtCall: Double { uptimeAtCall * 1000 }
    var scheduledUptimeStartMs: Double { scheduledUptimeStart * 1000 }

    var scheduledEngineStart: Double { engineTimeAtCall + startLeadSeconds }
    var scheduledUptimeStart: Double { uptimeAtCall + startLeadSeconds }

    func isLeadIn(beat k: Int) -> Bool { k < leadInBeats }
    func nominalOffset(beat k: Int) -> Double { Double(k) * ioiSeconds }
    func nominalEngineTime(beat k: Int) -> Double { scheduledEngineStart + nominalOffset(beat: k) }
    /// Assumes the engine clock and the uptime clock tick at the same rate (both are mach time).
    func nominalUptime(beat k: Int) -> Double { scheduledUptimeStart + nominalOffset(beat: k) }

    var summaryLine: String {
        "start: style=\(style.rawValue) beats=\(totalBeats) (lead-in \(leadInBeats)) ioi=\(fmt(ioiSeconds, 3)) s "
            + "engineTime=\(fmt(engineTimeAtCall, 6)) uptime=\(fmt(uptimeAtCall, 6)) lead=\(fmt(startLeadSeconds, 3)) s"
    }

    /// CSV: `#` comment lines with the record (pandas: `comment="#"`), then one row per beat.
    func csv() -> String {
        let iso = ISO8601DateFormatter()
        var lines: [String] = [
            "# BeatPulse self-test",
            "# wall_clock_iso,\(iso.string(from: wallClock))",
            "# device,\(deviceDescription)",
            "# style,\(style.rawValue)",
            "# pulses_per_beat,\(style.eventsPerBeat) (beat time is the first pulse)",
            "# ioi_s,\(fmt(ioiSeconds, 3))",
            "# total_beats,\(totalBeats)",
            "# lead_in_beats,\(leadInBeats)",
            "# engine_time_at_start_call_s,\(fmt(engineTimeAtCall, 6))",
            "# uptime_at_start_call_s,\(fmt(uptimeAtCall, 6))",
            "# start_lead_s,\(fmt(startLeadSeconds, 3))",
            "# scheduled_engine_start_s,\(fmt(scheduledEngineStart, 6))",
            "# scheduled_uptime_start_s,\(fmt(scheduledUptimeStart, 6))",
            "beat,is_lead_in,nominal_offset_s,nominal_engine_time_s,nominal_uptime_s",
        ]
        for k in 0..<totalBeats {
            lines.append("\(k),\(isLeadIn(beat: k) ? 1 : 0),\(fmt(nominalOffset(beat: k), 3)),"
                         + "\(fmt(nominalEngineTime(beat: k), 6)),\(fmt(nominalUptime(beat: k), 6))")
        }
        return lines.joined(separator: "\n") + "\n"
    }

    private func fmt(_ x: Double, _ digits: Int) -> String { String(format: "%.\(digits)f", x) }
}
