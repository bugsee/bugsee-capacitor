// channelNetworkEvent wire schema (bridge contract A2) -> the public BugseeNetworkEvent.
//
// Unknown fields are rejected. `stage` uses the SDKs' shared names (Android
// NetworkEvent.NetworkEventStage strings): before, complete, redirect, error, abort, timing,
// websocket. iOS mapping, by the SDK's own constants:
//   before -> BugseeNetworkEventBegin        complete -> BugseeNetworkEventComplete
//   error  -> BugseeNetworkEventError        abort    -> BugseeNetworkEventCancel
//   redirect -> BugseeNetworkEventBegin with redirectedUrl (iOS has no redirect event type)
//   timing -> no iOS slot: accepted, not submitted
//   websocket -> BugseeWebSocket with webSocketEventType open|send|message|close|error
//                (`create` has no iOS slot: accepted, not submitted)
// Fields iOS has no slot for (bodyByteSize, statusText, errorShortMessage, timings) are accepted and ignored, never an error. null is treated as absent.
// errorDescription goes into the SDK's error slot as { description }. size/bodyByteSize are
// non-negative integers; responseCode is 0 (none) or 100..599.
import Foundation
import Bugsee

enum NetworkWire {
    static let knownFields: Set<String> = [
        "stage", "id", "timestamp", "mechanism", "method", "url", "redirectedUrl", "headers", "body", "size",
        "bodyByteSize", "bodyAbsenceReason", "responseCode", "statusText", "errorShortMessage", "errorDescription",
        "timings", "webSocketEventType",
    ]
    static let stages: Set<String> = ["before", "complete", "redirect", "error", "abort", "timing", "websocket"]
    static let socketEvents: Set<String> = ["create", "open", "send", "message", "close", "error"]
    /// The five wire strings (A21) -> the SDK's own BugseeNetworkBody* symbols. `no_data` has no
    /// symbol in the iOS SDK; its literal is the shared wire string.
    static let absenceReasons: [String: String] = [
        "no_data": "no_data",
        "size_too_large": BugseeNetworkBodySizeTooLarge,
        "unsupported_content_type": BugseeNetworkBodyUnsupportedContentType,
        "no_content_type": BugseeNetworkBodyNoContentType,
        "cant_read_data": BugseeNetworkBodyCantReadData,
    ]

    /// nil = invalid; .some(nil) = valid, nothing to submit; .some(event) = submit.
    static func parse(_ d: [String: Any]) -> BugseeNetworkEvent?? {
        for key in d.keys where !knownFields.contains(key) { return nil }

        func str(_ k: String) -> String?? {
            guard JSONPayload.value(d, k) != nil else { return .some(nil) }
            guard let s = JSONPayload.string(d, k) else { return nil }
            return .some(s)
        }
        func num(_ k: String) -> Double?? {
            guard JSONPayload.value(d, k) != nil else { return .some(nil) }
            guard let n = JSONPayload.number(d, k) else { return nil }
            return .some(n)
        }
        func integral(_ k: String) -> Int64?? {
            guard let n = num(k) else { return nil }
            guard let v = n else { return .some(nil) }
            guard v == v.rounded(), abs(v) < 9.0e18 else { return nil }
            return .some(Int64(v))
        }
        func map(_ k: String) -> [String: Any]?? {
            guard let raw = JSONPayload.value(d, k) else { return .some(nil) }
            guard let o = raw as? [String: Any] else { return nil }
            return .some(o)
        }

        guard let stage = JSONPayload.string(d, "stage"), stages.contains(stage),
              let id = str("id"), let timestamp = num("timestamp"), let mechanism = str("mechanism"),
              let method = str("method"), let url = str("url"), let redirected = str("redirectedUrl"),
              let headersAny = map("headers"), let body = str("body"), let size = integral("size"),
              let bodyByteSize = integral("bodyByteSize"), let absence = str("bodyAbsenceReason"),
              let responseCode = integral("responseCode"), str("statusText") != nil,
              str("errorShortMessage") != nil, let errorDescription = str("errorDescription"), map("timings") != nil,
              let socketEvent = str("webSocketEventType") else { return nil }

        var headers: [String: String]?
        if let h = headersAny {
            var out: [String: String] = [:]
            for (k, v) in h { guard let s = v as? String else { return nil }; out[k] = s }
            headers = out
        }
        if let a = absence, absenceReasons[a] == nil { return nil }
        if let s = socketEvent, !socketEvents.contains(s) { return nil }
        if let c = responseCode, !(c == 0 || (100...599).contains(c)) { return nil }
        if let z = size, z < 0 { return nil }
        if let bb = bodyByteSize, bb < 0 { return nil }
        var errorSlot: [String: Any]?
        if let desc = errorDescription ?? nil { errorSlot = ["description": desc] }

        let kind: BugseeNetworkType
        let sdkEvent: String
        switch stage {
        case "before", "redirect": kind = BugseeNetwork; sdkEvent = BugseeNetworkEventBegin
        case "complete": kind = BugseeNetwork; sdkEvent = BugseeNetworkEventComplete
        case "error": kind = BugseeNetwork; sdkEvent = BugseeNetworkEventError
        case "abort": kind = BugseeNetwork; sdkEvent = BugseeNetworkEventCancel
        case "websocket":
            kind = BugseeWebSocket
            switch socketEvent ?? nil {
            case "open": sdkEvent = BugseeWebSocketEventOpen
            case "send": sdkEvent = BugseeWebSocketEventSend
            case "message": sdkEvent = BugseeWebSocketEventMessage
            case "close": sdkEvent = BugseeWebSocketEventClose
            case "error": sdkEvent = BugseeWebSocketEventError
            case nil: return nil               // a websocket stage needs its event name
            default: return .some(nil)         // create: no iOS slot
            }
        default: return .some(nil)             // timing: no iOS slot
        }

        let event = BugseeNetworkEvent(id: (id ?? nil) ?? UUID().uuidString, httPmethod: method ?? nil, type: kind,
                                       bugseeEventType: sdkEvent, url: url ?? nil,
                                       redirectedUrl: redirected ?? nil,
                                       body: (body ?? nil)?.data(using: .utf8), error: errorSlot, headers: headers,
                                       noBodyReason: (absence ?? nil).flatMap { absenceReasons[$0] }, dataSize: (size ?? nil) ?? 0,
                                       responseCode: Int((responseCode ?? nil) ?? 0))
        event.mechanism = mechanism ?? nil
        event.timestamp = (timestamp ?? nil) ?? 0
        return .some(event)
    }
}
