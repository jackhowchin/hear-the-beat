import CoreHaptics
import XCTest
@testable import BeatPulse

final class PatternBuilderTests: XCTestCase {
    typealias Dict = [CHHapticPattern.Key: Any]

    // MARK: helpers

    private func events(_ d: Dict) -> [Dict] {
        let entries = d[.pattern] as! [Dict]
        return entries.map { $0[.event] as! Dict }
    }

    private func parameter(_ event: Dict, _ id: CHHapticEvent.ParameterID) -> Double? {
        let params = event[.eventParameters] as! [Dict]
        for p in params where (p[.parameterID] as? String) == id.rawValue {
            return p[.parameterValue] as? Double
        }
        return nil
    }

    private func time(_ e: Dict) -> Double { e[.time] as! Double }
    private func type(_ e: Dict) -> String { e[.eventType] as! String }

    // MARK: tests

    func testEventCountPerStyle() throws {
        for style in PulseStyle.allCases {
            let d = try PatternBuilder.dictionary(style: style, beatCount: 240, ioi: 0.75)
            XCTAssertEqual(events(d).count, 240 * style.eventsPerBeat, "\(style)")
        }
        XCTAssertEqual(PulseStyle.doublePulse.eventsPerBeat, 2)
    }

    func testBeatTimesAreKTimesIOI() throws {
        let ioi = 0.75
        let d = try PatternBuilder.dictionary(style: .transientMedium, beatCount: 240, ioi: ioi)
        for (k, e) in events(d).enumerated() {
            XCTAssertEqual(time(e), Double(k) * ioi, accuracy: 1e-12, "beat \(k)")
        }
        XCTAssertEqual(PatternBuilder.beatOffsets(count: 4, ioi: ioi), [0, 0.75, 1.5, 2.25])
    }

    func testNoDriftAtLastBeat() throws {
        let d = try PatternBuilder.dictionary(style: .transientMedium, beatCount: 248, ioi: 0.75)
        XCTAssertEqual(time(events(d).last!), 247 * 0.75, accuracy: 1e-12)
    }

    func testTransientMediumParameters() throws {
        let d = try PatternBuilder.dictionary(style: .transientMedium, beatCount: 3, ioi: 0.75)
        for e in events(d) {
            XCTAssertEqual(type(e), CHHapticEvent.EventType.hapticTransient.rawValue)
            XCTAssertEqual(parameter(e, .hapticIntensity), 1.0)
            XCTAssertEqual(parameter(e, .hapticSharpness), 0.5)
            XCTAssertNil(e[.eventDuration])
        }
    }

    func testTransientSoftParameters() throws {
        let d = try PatternBuilder.dictionary(style: .transientSoft, beatCount: 3, ioi: 0.75)
        for e in events(d) {
            XCTAssertEqual(type(e), CHHapticEvent.EventType.hapticTransient.rawValue)
            XCTAssertEqual(parameter(e, .hapticIntensity), 1.0)
            XCTAssertEqual(parameter(e, .hapticSharpness), 0.1)
        }
    }

    func testContinuousShortIsShortAndBelowCap() throws {
        let d = try PatternBuilder.dictionary(style: .continuousShort, beatCount: 240, ioi: 0.75)
        for e in events(d) {
            XCTAssertEqual(type(e), CHHapticEvent.EventType.hapticContinuous.rawValue)
            XCTAssertEqual(e[.eventDuration] as? Double, 0.06)
            XCTAssertEqual(parameter(e, .hapticIntensity), 1.0)
            XCTAssertEqual(parameter(e, .hapticSharpness), 0.2)
            XCTAssertLessThanOrEqual(e[.eventDuration] as! Double, 30.0)
        }
    }

    func testDoublePulseHasTwoTransientsPerBeat() throws {
        let ioi = 0.75
        let es = events(try PatternBuilder.dictionary(style: .doublePulse, beatCount: 5, ioi: ioi))
        XCTAssertEqual(es.count, 10)
        for k in 0..<5 {
            XCTAssertEqual(time(es[2 * k]), Double(k) * ioi, accuracy: 1e-12)
            XCTAssertEqual(time(es[2 * k + 1]), Double(k) * ioi + 0.08, accuracy: 1e-12)
            XCTAssertEqual(type(es[2 * k]), CHHapticEvent.EventType.hapticTransient.rawValue)
            XCTAssertEqual(parameter(es[2 * k + 1], .hapticIntensity), 1.0)
        }
    }

    func testLongContinuousIsTheDefaultAndTheFeltPulse() throws {
        XCTAssertEqual(Config.defaultStyle, .longContinuous)
        XCTAssertEqual(PulseStyle.longContinuous.eventsPerBeat, 1)
        let d = try PatternBuilder.dictionary(style: .longContinuous, beatCount: 240, ioi: 0.75)
        XCTAssertEqual(events(d).count, 240)
        for e in events(d) {
            XCTAssertEqual(type(e), CHHapticEvent.EventType.hapticContinuous.rawValue)
            XCTAssertEqual(e[.eventDuration] as? Double, 0.4)
            XCTAssertEqual(parameter(e, .hapticIntensity), 1.0)
            XCTAssertEqual(parameter(e, .hapticSharpness), 0.5)
        }
        // A pulse must end before the next beat starts.
        XCTAssertLessThan(Config.longPulseDurationSeconds, Config.ioiSeconds)
    }

    // MARK: rhythm demo (a feel test only)

    func testRhythmDemoIsThirtySecondsAtEightyBPM() {
        XCTAssertEqual(Config.beatsPerMinute, 80)
        XCTAssertEqual(Config.rhythmDemoBeatCount, 40)
        XCTAssertEqual(Config.rhythmDemoSeconds, 30, accuracy: 1e-9)
        for bar in Config.rhythmDemoBars { XCTAssertEqual(bar.count, Config.rhythmBeatsPerBar, bar) }
    }

    func testRhythmDemoPlacesKicksDoubleKicksAndRests() throws {
        let ioi = 0.75
        let bars = Config.rhythmDemoBars
        let es = events(try PatternBuilder.rhythmDictionary(bars: bars, ioi: ioi))
        // 36 kicks, 2 double kicks (2 pulses each), 2 rests: 40 pulses.
        XCTAssertEqual(es.count, 40)
        XCTAssertEqual(time(es[0]), 0)
        let times = es.map(time)
        // Bar 4 ends with a double kick: its fourth beat is beat number 3 * 4 + 3 = 15 (counting from 0).
        let doubleAt = Double(3 * 4 + 3) * ioi
        XCTAssertTrue(times.contains { abs($0 - doubleAt) < 1e-12 })
        XCTAssertTrue(times.contains { abs($0 - (doubleAt + 0.5 * ioi)) < 1e-12 })
        let doubleEvents = es.filter { abs(time($0) - doubleAt) < 1e-12 || abs(time($0) - (doubleAt + 0.5 * ioi)) < 1e-12 }
        for e in doubleEvents { XCTAssertEqual(e[.eventDuration] as? Double, Config.doubleKickPulseSeconds) }
        // Bar 7 is "XX--": beats 3 and 4 are silent.
        for slot in 2...3 {
            let start = Double(6 * 4 + slot) * ioi
            XCTAssertFalse(times.contains { $0 >= start - 1e-9 && $0 < start + ioi - 1e-9 }, "rest at bar 7 slot \(slot)")
        }
        // A plain kick is the long pulse.
        let firstKick = es[0]
        XCTAssertEqual(type(firstKick), CHHapticEvent.EventType.hapticContinuous.rawValue)
        XCTAssertEqual(firstKick[.eventDuration] as? Double, Config.longPulseDurationSeconds)
    }

    func testRhythmDemoPulsesNeverOverlapAndKeepAGap() throws {
        let es = events(try PatternBuilder.rhythmDictionary(bars: Config.rhythmDemoBars, ioi: Config.ioiSeconds))
        for (a, b) in zip(es, es.dropFirst()) {
            let gap = time(b) - (time(a) + (a[.eventDuration] as! Double))
            XCTAssertGreaterThanOrEqual(gap, 0.1, "pulses at \(time(a)) and \(time(b))")
        }
    }

    func testRhythmDemoDeviatesRepeatedlyAcrossTheThirtySeconds() {
        let deviating = Config.rhythmDemoBars.enumerated().filter { $0.element != "XXXX" }.map { $0.offset + 1 }
        XCTAssertGreaterThanOrEqual(deviating.count, 3)
        XCTAssertLessThanOrEqual(deviating.first!, 4)
        XCTAssertGreaterThanOrEqual(deviating.last!, Config.rhythmDemoBars.count - 1)
    }

    func testRhythmRejectsBadInput() {
        XCTAssertThrowsError(try PatternBuilder.rhythmDictionary(bars: ["XXX"], ioi: 0.75))
        XCTAssertThrowsError(try PatternBuilder.rhythmDictionary(bars: ["XXQX"], ioi: 0.75))
        XCTAssertThrowsError(try PatternBuilder.rhythmDictionary(bars: ["----"], ioi: 0.75))
        XCTAssertThrowsError(try PatternBuilder.rhythmDictionary(bars: [], ioi: 0.75))
        XCTAssertThrowsError(try PatternBuilder.rhythmDictionary(bars: ["XXXX"], ioi: 0))
    }

    func testCoreHapticsAcceptsTheRhythmDemo() throws {
        let pattern = try PatternBuilder.rhythmPattern(bars: Config.rhythmDemoBars, ioi: Config.ioiSeconds)
        XCTAssertGreaterThan(pattern.duration, 29.0)
        XCTAssertLessThan(pattern.duration, 31.0)
    }

    func testInvalidInputThrows() {
        XCTAssertThrowsError(try PatternBuilder.dictionary(style: .transientMedium, beatCount: 0, ioi: 0.75))
        XCTAssertThrowsError(try PatternBuilder.dictionary(style: .transientMedium, beatCount: 5, ioi: 0))
    }

    func testCoreHapticsAcceptsEveryGeneratedPattern() throws {
        for style in PulseStyle.allCases {
            let pattern = try PatternBuilder.pattern(style: style, beatCount: 248, ioi: 0.75)
            XCTAssertGreaterThan(pattern.duration, 247 * 0.75 - 1e-6, "\(style)")
        }
        XCTAssertNoThrow(try PatternBuilder.preflightPattern())
    }

    func testLoadsHandWrittenAHAP() throws {
        let json = """
        {
          "Version": 1.0,
          "Pattern": [
            { "Event": { "Time": 0.0, "EventType": "HapticTransient",
                         "EventParameters": [
                           { "ParameterID": "HapticIntensity", "ParameterValue": 1.0 },
                           { "ParameterID": "HapticSharpness", "ParameterValue": 0.5 } ] } },
            { "Event": { "Time": 0.75, "EventType": "HapticContinuous", "EventDuration": 0.06,
                         "EventParameters": [
                           { "ParameterID": "HapticIntensity", "ParameterValue": 0.8 } ] } }
          ]
        }
        """
        let pattern = try PatternBuilder.pattern(fromAHAP: json)
        XCTAssertEqual(pattern.duration, 0.81, accuracy: 0.01)
    }

    func testRejectsBadAHAP() {
        XCTAssertThrowsError(try PatternBuilder.pattern(fromAHAP: "not json"))
        XCTAssertThrowsError(try PatternBuilder.pattern(fromAHAP: "[1,2,3]"))
    }

    func testStartRecordCSV() {
        let r = StartRecord(style: .transientMedium, totalBeats: 10, leadInBeats: 8, ioiSeconds: 0.75,
                            engineTimeAtCall: 100, uptimeAtCall: 5000, startLeadSeconds: 0.25,
                            wallClock: Date(timeIntervalSince1970: 0), deviceDescription: "test")
        let lines = r.csv().split(separator: "\n").map(String.init)
        let rows = lines.filter { !$0.hasPrefix("#") }
        XCTAssertEqual(rows.count, 1 + 10)
        XCTAssertEqual(rows[1], "0,1,0.000,100.250000,5000.250000")
        XCTAssertEqual(rows[10], "9,0,6.750,107.000000,5007.000000")
        XCTAssertTrue(lines.contains("# lead_in_beats,8"))
    }
}
