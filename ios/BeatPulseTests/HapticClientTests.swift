import XCTest
@testable import BeatPulse

@MainActor
final class MockTransport: ClientTransport {
    var onOpen: (() -> Void)?
    var onClose: ((String) -> Void)?
    var onText: ((String, Double) -> Void)?
    var sent: [HapticMessage] = []
    var connectedURL: URL?
    func connect(url: URL) { connectedURL = url }
    func send(_ text: String) { sent.append(try! HapticMessage.decode(text)) }
    func close() {}
}

@MainActor
final class MockPlayer: HapticPreparedPlayer {
    var startCalls: [Double] = []
    var failStart = false
    func start(atEngineTime: Double) throws {
        if failStart { throw NSError(domain: "mock", code: 1) }
        startCalls.append(atEngineTime)
    }
}

@MainActor
final class MockBackend: HapticBackend {
    var supportsHaptics = true
    var engineRunning = true
    var engineTimeS = 810.0
    var uptime = 51_000.0
    var players: [MockPlayer] = []
    var failMake = false
    var failStart = false
    var failPreflight = false
    var preflights: [(Int, Double)] = []
    var stops = 0
    var made: [[String: Any]] = []

    func sampleClocks() -> (engineTimeS: Double, uptimeMs: Double)? { (engineTimeS, uptime) }
    func makePlayer(ahap: [String: Any]) throws -> HapticPreparedPlayer {
        if failMake { throw PatternError.invalidAHAP("mock") }
        made.append(ahap)
        let p = MockPlayer()
        p.failStart = failStart
        players.append(p)
        return p
    }
    func playPreflight(count: Int, spacingMs: Double) throws {
        if failPreflight { throw HapticEngineError.notRunning }
        preflights.append((count, spacingMs))
    }
    func stopPlayback() { stops += 1 }
}

@MainActor
final class HapticClientTests: XCTestCase {
    private var backend: MockBackend!
    private var transport: MockTransport!
    private var client: HapticClient!
    private var now = 51_000.0

    override func setUp() async throws {
        backend = MockBackend()
        transport = MockTransport()
        client = HapticClient(backend: backend, transport: transport, model: "iPhone-test", os: "iOS-test", appVersion: "9.9",
                              uptimeMs: { [unowned self] in self.now })
    }

    private func open() {
        client.connect(url: URL(string: "ws://127.0.0.1:8081/ws")!)
        transport.onOpen?()
        transport.sent.removeAll() // hello and arm are checked in their own test
    }

    private func feed(_ m: HapticMessage, at stamp: Double? = nil) {
        transport.onText?(try! m.encodedText(), stamp ?? now)
    }

    private let ahap3 = JSONValue.object([
        "Version": .number(1),
        "Pattern": .array((0..<3).map { k in
            .object(["Event": .object(["Time": .number(Double(k) * 0.75), "EventType": .string("HapticTransient"),
                                       "EventParameters": .array([.object(["ParameterID": .string("HapticIntensity"), "ParameterValue": .number(1)])])])])
        }),
    ])

    func testOpenSendsHelloThenArm() {
        client.connect(url: URL(string: "ws://127.0.0.1:8081/ws")!)
        transport.onOpen?()
        XCTAssertEqual(transport.sent, [
            .hello(client: "ios-native", model: "iPhone-test", os: "iOS-test", appVersion: "9.9", protocolVersion: Config.protocolVersion),
            .arm(armed: true, engineRunning: true),
        ])
        XCTAssertTrue(client.state.connected)
    }

    func testNotArmedWhenTheEngineIsDownOrTheAppIsInTheBackground() {
        backend.engineRunning = false
        client.connect(url: URL(string: "ws://x/ws")!)
        transport.onOpen?()
        XCTAssertEqual(transport.sent.last, .arm(armed: false, engineRunning: false))
        backend.engineRunning = true
        client.setForeground(false)
        XCTAssertEqual(transport.sent.last, .arm(armed: false, engineRunning: true))
        client.setForeground(true)
        XCTAssertEqual(transport.sent.last, .arm(armed: true, engineRunning: true))
    }

    func testSyncPingIsAnsweredWithTheReceiveStampAndAFreshSendStamp() {
        open()
        now = 51_200
        feed(.syncPing(id: 7, tSendMs: 12_345.5), at: 51_199.25) // received at 51_199.25, answered at 51_200
        XCTAssertEqual(transport.sent, [.syncPong(id: 7, tPingSendMs: 12_345.5, tRecvMs: 51_199.25, tSendMs: 51_200)])
    }

    func testHeartbeatCarriesUptimeInMillisecondsAndState() {
        open()
        now = 52_000
        client.sendHeartbeat()
        XCTAssertEqual(transport.sent.first, .heartbeat(n: 1, tClientMs: 52_000, armed: true, engineRunning: true))
    }

    func testOwnPingMeasuresTheRoundTrip() {
        open()
        now = 60_000
        client.sendHeartbeat(); client.sendHeartbeat() // the second one carries the status ping
        guard case let .syncPing(id, tSend)? = transport.sent.last else { return XCTFail("no ping sent") }
        // the laptop received it 3 ms after we sent it (its clock is arbitrary) and answered 0.5 ms later
        feed(.syncPong(id: id, tPingSendMs: tSend, tRecvMs: 1_000_003, tSendMs: 1_000_003.5), at: now + 4.5)
        XCTAssertEqual(client.state.lastRttMs!, 4.0, accuracy: 1e-9)
    }

    // MARK: block_pattern

    func testBlockPatternIsBuiltStartedOnceAndReportedInTheWireUnits() throws {
        open()
        backend.engineTimeS = 810.442
        backend.uptime = 51_201.2
        let startAt = 51_201.2 + 2_000.0 // 2 s ahead
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: startAt, eventCount: 3))

        XCTAssertEqual(backend.players.count, 1)
        XCTAssertEqual(backend.players[0].startCalls.count, 1, "exactly one start call")
        XCTAssertEqual(backend.players[0].startCalls[0], 810.442 + 2.0, accuracy: 1e-9)
        XCTAssertEqual(transport.sent, [
            .patternReady(block: "B4", attempt: 1, ok: true, error: nil),
            .patternStarted(block: "B4", attempt: 1, engineTimeS: 810.442, engineStartAtS: 812.442, uptimeMs: 51_201.2, requestedStartMs: startAt),
        ])
        XCTAssertNotNil((backend.made[0]["Pattern"] as? [Any]))
    }

    func testTooShortALeadIsAnsweredLateAndNothingStarts() {
        open()
        backend.uptime = 51_000
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: 51_000 + Config.minStartLeadMs - 200, eventCount: 3))
        XCTAssertEqual(transport.sent, [.patternReady(block: "B4", attempt: 1, ok: false, error: "late")])
        XCTAssertEqual(backend.players.first?.startCalls.count ?? 0, 0)
        XCTAssertEqual(client.state.lastBlock, "B4 attempt 1: late (lead 300 ms)")
    }

    func testAStartInThePastIsLateToo() {
        open()
        feed(.blockPattern(block: "B2", attempt: 3, ahap: ahap3, startAtClientMs: 50_000, eventCount: 3))
        XCTAssertEqual(transport.sent, [.patternReady(block: "B2", attempt: 3, ok: false, error: "late")])
    }

    func testALeadExactlyAtTheMinimumStarts() {
        open()
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: 51_000 + Config.minStartLeadMs, eventCount: 3))
        XCTAssertEqual(backend.players[0].startCalls.count, 1)
    }

    func testAStartThatThrowsIsReportedAsNotReady() {
        open()
        backend.failStart = true
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: 53_000, eventCount: 3))
        guard case let .patternReady(_, _, ok, error)? = transport.sent.first else { return XCTFail("no pattern_ready") }
        XCTAssertFalse(ok)
        XCTAssertTrue(error?.hasPrefix("start failed") == true)
        XCTAssertEqual(transport.sent.count, 1, "no pattern_started after a failed start")
    }

    func testEventCountMismatchAndABrokenPatternAreRefused() {
        open()
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: 53_000, eventCount: 4))
        XCTAssertEqual(transport.sent.last, .patternReady(block: "B4", attempt: 1, ok: false, error: "event_count mismatch"))
        backend.failMake = true
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: 53_000, eventCount: 3))
        guard case let .patternReady(_, _, ok, error)? = transport.sent.last else { return XCTFail() }
        XCTAssertFalse(ok)
        XCTAssertTrue(error?.hasPrefix("pattern rejected") == true)
    }

    func testRefusedWhenTheEngineIsNotRunning() {
        open()
        backend.engineRunning = false
        feed(.blockPattern(block: "B4", attempt: 1, ahap: ahap3, startAtClientMs: 53_000, eventCount: 3))
        XCTAssertEqual(transport.sent, [.patternReady(block: "B4", attempt: 1, ok: false, error: "engine not running")])
    }

    func testStopPatternStopsPlayback() {
        open()
        feed(.stopPattern(block: "B4", attempt: 1))
        XCTAssertEqual(backend.stops, 1)
    }

    // MARK: pre-flight and engine

    func testPreflightPulseIsPlayedAndAnswered() {
        open()
        feed(.preflightPulse(id: 5, count: 3, spacingMs: 750))
        XCTAssertEqual(backend.preflights.count, 1)
        XCTAssertEqual(backend.preflights[0].0, 3)
        XCTAssertEqual(backend.preflights[0].1, 750)
        XCTAssertEqual(transport.sent, [.preflightResult(id: 5, played: true, engineRunning: true, error: nil)])
    }

    func testPreflightFailureIsReported() {
        open()
        backend.failPreflight = true
        backend.engineRunning = false
        feed(.preflightPulse(id: 6, count: 3, spacingMs: 750))
        guard case let .preflightResult(id, played, running, error)? = transport.sent.first else { return XCTFail() }
        XCTAssertEqual(id, 6)
        XCTAssertFalse(played)
        XCTAssertFalse(running)
        XCTAssertNotNil(error)
    }

    func testEngineStoppedMidBlockReportsTheBlockThenRearms() {
        open()
        feed(.blockPattern(block: "B5", attempt: 2, ahap: ahap3, startAtClientMs: 53_000, eventCount: 3))
        transport.sent.removeAll()
        backend.engineRunning = false
        client.engineChanged(stoppedReason: "audio session interrupted")
        XCTAssertEqual(transport.sent, [
            .engineStopped(reason: "audio session interrupted", block: "B5", attempt: 2),
            .arm(armed: false, engineRunning: false),
        ])
    }

    func testWelcomeWithOkFalseIsShown() {
        open()
        feed(.welcome(protocolVersion: 3, ok: false, error: "version"))
        XCTAssertFalse(client.state.welcomed)
        XCTAssertTrue(client.state.message.contains("refused"))
    }

    func testGarbageFramesAreIgnored() {
        open()
        transport.onText?("not json", now)
        transport.onText?(#"{"type":"unknown"}"#, now)
        XCTAssertTrue(transport.sent.isEmpty)
    }
}
