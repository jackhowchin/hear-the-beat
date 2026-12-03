import CoreHaptics
import XCTest
@testable import BeatPulse

/// Cross-language proof: the fixtures are written by `tools/export-protocol-fixtures.ts` from the TypeScript
/// samples and from `buildAhapPattern`. Swift decodes and re-encodes exactly those files.
final class ProtocolFixtureTests: XCTestCase {
    private func fixtureURLs() -> [URL] {
        let bundle = Bundle(for: ProtocolFixtureTests.self)
        let urls = (bundle.urls(forResourcesWithExtension: "json", subdirectory: nil) ?? [])
            + (bundle.urls(forResourcesWithExtension: "json", subdirectory: "Fixtures") ?? [])
        return urls.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private func fixture(_ name: String) throws -> (text: String, object: [String: Any]) {
        guard let url = fixtureURLs().first(where: { $0.lastPathComponent == name }) else {
            throw XCTSkip("fixture \(name) is not in the test bundle")
        }
        let data = try Data(contentsOf: url)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return (String(decoding: data, as: UTF8.self), object)
    }

    private func messageFixtures() -> [URL] {
        fixtureURLs().filter {
            let n = $0.lastPathComponent
            return n.hasPrefix("client_") || n.hasPrefix("server_") || n == "block_pattern_built.json"
        }
    }

    func testFixturesArePresent() {
        let names = fixtureURLs().map { $0.lastPathComponent }
        XCTAssertGreaterThanOrEqual(messageFixtures().count, 17, "fixtures found: \(names)")
        XCTAssertTrue(names.contains("ahap_short.json"))
        XCTAssertTrue(names.contains("config_haptic.json"))
    }

    func testEveryMessageFixtureDecodesAndReEncodesToTheSameJSON() throws {
        for url in messageFixtures() {
            let name = url.lastPathComponent
            let data = try Data(contentsOf: url)
            let original = try JSONSerialization.jsonObject(with: data) as! NSDictionary
            let message = try JSONDecoder().decode(HapticMessage.self, from: data)
            let reencoded = try JSONEncoder().encode(message)
            let again = try JSONSerialization.jsonObject(with: reencoded) as! NSDictionary
            XCTAssertEqual(again, original, "round trip changed \(name)")
        }
    }

    func testEveryMessageTypeOfTheContractIsCovered() {
        let types = Set(messageFixtures().compactMap { url -> String? in
            guard let data = try? Data(contentsOf: url),
                  let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
            return o["type"] as? String
        })
        let contract: Set<String> = ["hello", "arm", "sync_ping", "sync_pong", "pattern_ready", "pattern_started", "engine_stopped",
                                     "heartbeat", "preflight_result", "fired", "welcome", "block_pattern", "stop_pattern",
                                     "preflight_pulse", "schedule"]
        XCTAssertEqual(types, contract)
    }

    func testDecodedValuesMatchTheTypeScriptSamples() throws {
        let hello = try HapticMessage.decode(try fixture("client_hello.json").text)
        XCTAssertEqual(hello, .hello(client: "ios-native", model: "iPhone15,4", os: "iOS 26.1", appVersion: "0.1.0", protocolVersion: 2))
        let started = try HapticMessage.decode(try fixture("client_pattern_started.json").text)
        XCTAssertEqual(started, .patternStarted(block: "B4", attempt: 1, engineTimeS: 810.442, engineStartAtS: 812.442,
                                                uptimeMs: 51_201.2, requestedStartMs: 53_200))
        let stopped = try HapticMessage.decode(try fixture("client_engine_stopped.json").text)
        XCTAssertEqual(stopped, .engineStopped(reason: "audioSessionInterrupted", block: "B4", attempt: 1))
        let ready = try HapticMessage.decode(try fixture("client_pattern_ready.json").text)
        XCTAssertEqual(ready, .patternReady(block: "B4", attempt: 1, ok: true, error: nil))
        guard case let .blockPattern(block, attempt, ahap, startAt, count) = try HapticMessage.decode(try fixture("server_block_pattern.json").text) else {
            return XCTFail("not a block_pattern")
        }
        XCTAssertEqual([block, String(attempt)], ["B4", "1"])
        XCTAssertEqual(startAt, 53_200)
        XCTAssertEqual(count, 3)
        XCTAssertEqual(ahap.patternEventCount, 3)
    }

    func testNullableKeysAreEncodedAsExplicitNull() throws {
        // contracts.md: the required-key check is "key present", so a nil error must still be on the wire.
        let text = try HapticMessage.patternReady(block: "B1", attempt: 1, ok: true, error: nil).encodedText()
        let o = try JSONSerialization.jsonObject(with: Data(text.utf8)) as! [String: Any]
        XCTAssertTrue(o["error"] is NSNull)
        let stopped = try HapticMessage.engineStopped(reason: "x", block: nil, attempt: nil).encodedText()
        let s = try JSONSerialization.jsonObject(with: Data(stopped.utf8)) as! [String: Any]
        XCTAssertTrue(s["block"] is NSNull)
        XCTAssertTrue(s["attempt"] is NSNull)
    }

    func testUnknownTypeIsRejected() {
        XCTAssertThrowsError(try HapticMessage.decode(#"{"type":"nope"}"#))
        XCTAssertThrowsError(try HapticMessage.decode(#"{"type":"arm","armed":true}"#))
    }

    // MARK: AHAP from the real TypeScript builder

    private func eventTimes(_ ahap: [String: Any]) -> [Double] {
        (ahap["Pattern"] as! [[String: Any]]).map { ($0["Event"] as! [String: Any])["Time"] as! Double }
    }

    private func events(_ ahap: [String: Any]) -> [[String: Any]] {
        (ahap["Pattern"] as! [[String: Any]]).map { $0["Event"] as! [String: Any] }
    }

    private func parameter(_ event: [String: Any], _ id: String) -> Double? {
        (event["EventParameters"] as? [[String: Any]])?.first { ($0["ParameterID"] as? String) == id }?["ParameterValue"] as? Double
    }

    func testBuiltAHAPLoadsIntoCoreHaptics() throws {
        for name in ["ahap_short.json", "ahap_short_continuous.json", "ahap_short_transient.json"] {
            let ahap = try fixture(name).object
            XCTAssertNil(ahap["Metadata"], "no Metadata key may be sent")
            let pattern = try PatternBuilder.pattern(fromAHAPObject: ahap)   // ends in CHHapticPattern(dictionary:)
            // The pattern ends where its last event ends: the event's own duration, or 0 for a transient.
            let tail = events(ahap).last!["EventDuration"] as? Double ?? 0
            XCTAssertEqual(pattern.duration, eventTimes(ahap).last! + tail, accuracy: 0.01, name)
            XCTAssertEqual(eventTimes(ahap).count, 12, name)
            XCTAssertEqual(eventTimes(ahap)[0], 0)
            XCTAssertEqual(eventTimes(ahap)[1], 0.75, accuracy: 1e-12)
            XCTAssertEqual(eventTimes(ahap)[11], 8.25, accuracy: 1e-12)
        }
    }

    /// The rig's default pulse (TypeScript `haptic.pulse*`) and the app's style E (`Config.longPulse*`) are one shape.
    func testTheRigDefaultPulseIsTheAppsLongPulse() throws {
        let ahap = try fixture("ahap_short.json").object
        for e in events(ahap) {
            XCTAssertEqual(e["EventType"] as? String, "HapticContinuous")
            XCTAssertEqual(e["EventDuration"] as? Double ?? -1, Config.longPulseDurationSeconds, accuracy: 1e-12)
            XCTAssertEqual(parameter(e, "HapticIntensity") ?? -1, Config.longPulseIntensity, accuracy: 1e-12)
            XCTAssertEqual(parameter(e, "HapticSharpness") ?? -1, Config.longPulseSharpness, accuracy: 1e-12)
        }
    }

    func testTheAHAPInsideABlockPatternMessageLoadsToo() throws {
        guard case let .blockPattern(_, _, ahap, _, count) = try HapticMessage.decode(try fixture("block_pattern_built.json").text) else {
            return XCTFail("not a block_pattern")
        }
        XCTAssertEqual(ahap.patternEventCount, count)
        _ = try PatternBuilder.pattern(fromAHAPObject: try XCTUnwrap(ahap.objectValue))
        // the sample from samples/protocols.ts has a continuous event with only one parameter: also loadable
        guard case let .blockPattern(_, _, sample, _, _) = try HapticMessage.decode(try fixture("server_block_pattern.json").text) else {
            return XCTFail("not a block_pattern")
        }
        _ = try PatternBuilder.pattern(fromAHAPObject: try XCTUnwrap(sample.objectValue))
    }

    func testStringEntryPointStillWorksAndAgreesWithTheObjectOne() throws {
        let f = try fixture("ahap_short.json")
        let a = try PatternBuilder.pattern(fromAHAP: f.text)
        let b = try PatternBuilder.pattern(fromAHAPObject: f.object)
        XCTAssertEqual(a.duration, b.duration, accuracy: 1e-9)
    }

    func testAnAHAPObjectWithoutPatternIsRejected() {
        XCTAssertThrowsError(try PatternBuilder.pattern(fromAHAPObject: ["Version": 1.0]))
    }

    // MARK: Values the phone mirrors from the TypeScript config

    func testMirroredConfigValuesMatchTheTypeScriptConfig() throws {
        let c = try fixture("config_haptic.json").object
        XCTAssertEqual(c["protocol_version"] as? Int, Config.protocolVersion)
        XCTAssertEqual(c["min_start_lead_ms"] as? Double, Config.minStartLeadMs)
        XCTAssertEqual((c["heartbeat_interval_ms"] as? Double).map { $0 / 1000 }, Config.heartbeatIntervalSeconds)
        XCTAssertEqual((c["max_continuous_event_ms"] as? Double).map { $0 / 1000 }, Config.maxContinuousEventSeconds)
        XCTAssertEqual(c["ws_path"] as? String, Config.wsPath)
        XCTAssertEqual(c["ws_port"] as? Int, Config.defaultPort)
    }

    // MARK: Units

    func testStartRecordHasTheWireUnitInMilliseconds() {
        let r = StartRecord(style: .transientMedium, totalBeats: 1, leadInBeats: 0, ioiSeconds: 0.75, engineTimeAtCall: 100,
                            uptimeAtCall: 51.2012, startLeadSeconds: 0.25, wallClock: Date(), deviceDescription: "test")
        XCTAssertEqual(r.uptimeMsAtCall, 51_201.2, accuracy: 1e-9)
        XCTAssertEqual(r.scheduledUptimeStartMs, 51_451.2, accuracy: 1e-9)
    }
}
