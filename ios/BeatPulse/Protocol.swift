import Foundation

/// A JSON value of any shape. Used for the `ahap` object of `block_pattern` (the wire carries an object, not
/// a string) so it round-trips exactly and can be handed to Core Haptics as a plain dictionary.
enum JSONValue: Codable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else if let o = try? c.decode([String: JSONValue].self) { self = .object(o) }
        else { throw DecodingError.dataCorruptedError(in: c, debugDescription: "unsupported JSON value") }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    /// Foundation form (`[String: Any]`, `[Any]`, `NSNumber`, `String`, `NSNull`) for CHHapticPattern and friends.
    var foundation: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.map { $0.foundation }
        case .object(let o): return o.mapValues { $0.foundation }
        }
    }

    var objectValue: [String: Any]? { foundation as? [String: Any] }

    /// Number of entries in `Pattern`, or nil when the shape is wrong. The cheap integrity check of `event_count`.
    var patternEventCount: Int? {
        guard case .object(let o) = self, case .array(let a)? = o["Pattern"] else { return nil }
        return a.count
    }
}

struct ScheduleBeat: Codable, Equatable {
    var k: Int
    var atClientMs: Double

    enum CodingKeys: String, CodingKey { case k; case atClientMs = "at_client_ms" }
}

/// Every message of the haptic protocol (docs/contracts.md, src/shared/protocols/haptic.ts), both directions,
/// one wire format. Times named `*_ms` that go to or come from the TAB's side of a ping-pong are on the clock of
/// whoever stamped them; `uptime_ms`, `t_client_ms`, `start_at_client_ms` and `requested_start_ms` are the
/// phone's monotonic clock (`ProcessInfo.systemUptime` times 1000), in MILLISECONDS.
enum HapticMessage: Codable, Equatable {
    // phone to tab
    case hello(client: String, model: String, os: String, appVersion: String, protocolVersion: Int)
    case arm(armed: Bool, engineRunning: Bool)
    case patternReady(block: String, attempt: Int, ok: Bool, error: String?)
    case patternStarted(block: String, attempt: Int, engineTimeS: Double, engineStartAtS: Double, uptimeMs: Double, requestedStartMs: Double)
    case engineStopped(reason: String, block: String?, attempt: Int?)
    case heartbeat(n: Int, tClientMs: Double, armed: Bool, engineRunning: Bool)
    case preflightResult(id: Int, played: Bool, engineRunning: Bool, error: String?)
    case fired(block: String, attempt: Int, k: Int, tClientMs: Double)
    // tab to phone
    case welcome(protocolVersion: Int, ok: Bool, error: String?)
    case blockPattern(block: String, attempt: Int, ahap: JSONValue, startAtClientMs: Double, eventCount: Int)
    case stopPattern(block: String, attempt: Int)
    case preflightPulse(id: Int, count: Int, spacingMs: Double)
    case schedule(block: String, attempt: Int, beats: [ScheduleBeat])
    // both directions
    case syncPing(id: Int, tSendMs: Double)
    case syncPong(id: Int, tPingSendMs: Double, tRecvMs: Double, tSendMs: Double)

    private struct Key: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init(_ s: String) { stringValue = s }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { return nil }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        func s(_ k: String) throws -> String { try c.decode(String.self, forKey: Key(k)) }
        func i(_ k: String) throws -> Int { try c.decode(Int.self, forKey: Key(k)) }
        func d(_ k: String) throws -> Double { try c.decode(Double.self, forKey: Key(k)) }
        func b(_ k: String) throws -> Bool { try c.decode(Bool.self, forKey: Key(k)) }
        func os(_ k: String) throws -> String? { try c.decodeIfPresent(String.self, forKey: Key(k)) }
        let type = try s("type")
        switch type {
        case "hello":
            self = .hello(client: try s("client"), model: try s("model"), os: try s("os"),
                          appVersion: try s("app_version"), protocolVersion: try i("protocol_version"))
        case "arm": self = .arm(armed: try b("armed"), engineRunning: try b("engine_running"))
        case "pattern_ready":
            self = .patternReady(block: try s("block"), attempt: try i("attempt"), ok: try b("ok"), error: try os("error"))
        case "pattern_started":
            self = .patternStarted(block: try s("block"), attempt: try i("attempt"), engineTimeS: try d("engine_time_s"),
                                   engineStartAtS: try d("engine_start_at_s"), uptimeMs: try d("uptime_ms"),
                                   requestedStartMs: try d("requested_start_ms"))
        case "engine_stopped":
            self = .engineStopped(reason: try s("reason"), block: try os("block"),
                                  attempt: try c.decodeIfPresent(Int.self, forKey: Key("attempt")))
        case "heartbeat":
            self = .heartbeat(n: try i("n"), tClientMs: try d("t_client_ms"), armed: try b("armed"), engineRunning: try b("engine_running"))
        case "preflight_result":
            self = .preflightResult(id: try i("id"), played: try b("played"), engineRunning: try b("engine_running"), error: try os("error"))
        case "fired":
            self = .fired(block: try s("block"), attempt: try i("attempt"), k: try i("k"), tClientMs: try d("t_client_ms"))
        case "welcome": self = .welcome(protocolVersion: try i("protocol_version"), ok: try b("ok"), error: try os("error"))
        case "block_pattern":
            self = .blockPattern(block: try s("block"), attempt: try i("attempt"), ahap: try c.decode(JSONValue.self, forKey: Key("ahap")),
                                 startAtClientMs: try d("start_at_client_ms"), eventCount: try i("event_count"))
        case "stop_pattern": self = .stopPattern(block: try s("block"), attempt: try i("attempt"))
        case "preflight_pulse": self = .preflightPulse(id: try i("id"), count: try i("count"), spacingMs: try d("spacing_ms"))
        case "schedule":
            self = .schedule(block: try s("block"), attempt: try i("attempt"), beats: try c.decode([ScheduleBeat].self, forKey: Key("beats")))
        case "sync_ping": self = .syncPing(id: try i("id"), tSendMs: try d("t_send_ms"))
        case "sync_pong":
            self = .syncPong(id: try i("id"), tPingSendMs: try d("t_ping_send_ms"), tRecvMs: try d("t_recv_ms"), tSendMs: try d("t_send_ms"))
        default:
            throw DecodingError.dataCorruptedError(forKey: Key("type"), in: c, debugDescription: "unknown message type \(type)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        func put<T: Encodable>(_ k: String, _ v: T) throws { try c.encode(v, forKey: Key(k)) }
        /// The contract's required-key check wants the key present, so an absent value is an explicit null.
        func putOpt<T: Encodable>(_ k: String, _ v: T?) throws {
            if let v { try c.encode(v, forKey: Key(k)) } else { try c.encodeNil(forKey: Key(k)) }
        }
        switch self {
        case let .hello(client, model, os, appVersion, protocolVersion):
            try put("type", "hello"); try put("client", client); try put("model", model); try put("os", os)
            try put("app_version", appVersion); try put("protocol_version", protocolVersion)
        case let .arm(armed, engineRunning):
            try put("type", "arm"); try put("armed", armed); try put("engine_running", engineRunning)
        case let .patternReady(block, attempt, ok, error):
            try put("type", "pattern_ready"); try put("block", block); try put("attempt", attempt); try put("ok", ok); try putOpt("error", error)
        case let .patternStarted(block, attempt, engineTimeS, engineStartAtS, uptimeMs, requestedStartMs):
            try put("type", "pattern_started"); try put("block", block); try put("attempt", attempt)
            try put("engine_time_s", engineTimeS); try put("engine_start_at_s", engineStartAtS)
            try put("uptime_ms", uptimeMs); try put("requested_start_ms", requestedStartMs)
        case let .engineStopped(reason, block, attempt):
            try put("type", "engine_stopped"); try put("reason", reason); try putOpt("block", block); try putOpt("attempt", attempt)
        case let .heartbeat(n, tClientMs, armed, engineRunning):
            try put("type", "heartbeat"); try put("n", n); try put("t_client_ms", tClientMs)
            try put("armed", armed); try put("engine_running", engineRunning)
        case let .preflightResult(id, played, engineRunning, error):
            try put("type", "preflight_result"); try put("id", id); try put("played", played)
            try put("engine_running", engineRunning); try putOpt("error", error)
        case let .fired(block, attempt, k, tClientMs):
            try put("type", "fired"); try put("block", block); try put("attempt", attempt); try put("k", k); try put("t_client_ms", tClientMs)
        case let .welcome(protocolVersion, ok, error):
            try put("type", "welcome"); try put("protocol_version", protocolVersion); try put("ok", ok); try putOpt("error", error)
        case let .blockPattern(block, attempt, ahap, startAtClientMs, eventCount):
            try put("type", "block_pattern"); try put("block", block); try put("attempt", attempt); try put("ahap", ahap)
            try put("start_at_client_ms", startAtClientMs); try put("event_count", eventCount)
        case let .stopPattern(block, attempt):
            try put("type", "stop_pattern"); try put("block", block); try put("attempt", attempt)
        case let .preflightPulse(id, count, spacingMs):
            try put("type", "preflight_pulse"); try put("id", id); try put("count", count); try put("spacing_ms", spacingMs)
        case let .schedule(block, attempt, beats):
            try put("type", "schedule"); try put("block", block); try put("attempt", attempt); try put("beats", beats)
        case let .syncPing(id, tSendMs):
            try put("type", "sync_ping"); try put("id", id); try put("t_send_ms", tSendMs)
        case let .syncPong(id, tPingSendMs, tRecvMs, tSendMs):
            try put("type", "sync_pong"); try put("id", id); try put("t_ping_send_ms", tPingSendMs)
            try put("t_recv_ms", tRecvMs); try put("t_send_ms", tSendMs)
        }
    }

    // MARK: Text helpers

    static func decode(_ text: String) throws -> HapticMessage {
        try JSONDecoder().decode(HapticMessage.self, from: Data(text.utf8))
    }

    func encodedText() throws -> String {
        let data = try JSONEncoder().encode(self)
        guard let text = String(data: data, encoding: .utf8) else { throw EncodingError.invalidValue(self, .init(codingPath: [], debugDescription: "not UTF-8")) }
        return text
    }
}
