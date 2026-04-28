package com.bugsee.capacitor;

import androidx.annotation.Nullable;

import com.bugsee.library.contracts.exchange.NetworkEvent;
import com.bugsee.library.contracts.exchange.NetworkEvent.NetworkBodyAbsenceReason;
import com.bugsee.library.contracts.exchange.NetworkEvent.NetworkEventStage;
import com.bugsee.library.contracts.exchange.NetworkEvent.WebSocketEventType;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;

/**
 * In-wrapper {@link NetworkEvent} implementation used to forward
 * XHR / fetch / WebSocket events captured on the JavaScript side
 * into Bugsee Android 7.x's synthetic event ingest API
 * ({@code Bugsee.addNetworkEvent}).
 *
 * <p>The SDK exposes {@code NetworkEvent} as an interface with
 * package-private concrete implementations, so embedders that produce
 * events from outside the bytecode-instrumented HTTP clients
 * (OkHttp / Ktor / Cronet) are expected to bring their own.
 */
final class BugseeNetworkEventImpl implements NetworkEvent {

    private final long timestamp;
    private final String id;
    private final NetworkEventStage stage;
    private final WebSocketEventType wsType;
    private final String method;
    private String url;
    private String body;
    private long size;
    private int bodyByteSize;
    private String errorShort;
    private String errorDescription;
    private Map<String, String> headers;
    private NetworkBodyAbsenceReason bodyAbsence;
    private int responseCode;
    private String statusText;
    private Map<String, Double> timings;

    private BugseeNetworkEventImpl(long timestamp,
                                   @Nullable String id,
                                   @Nullable NetworkEventStage stage,
                                   @Nullable WebSocketEventType wsType,
                                   @Nullable String method) {
        this.timestamp = timestamp;
        this.id = (id != null && !id.isEmpty()) ? id : UUID.randomUUID().toString();
        this.stage = stage;
        this.wsType = wsType;
        this.method = method;
    }

    /**
     * Builds a {@link NetworkEvent} from the JSON payload our JavaScript
     * network handler ({@code src/network/utils.ts → sendNetworkEvent})
     * passes through the bridge as a single {@code event} string.
     *
     * Returns {@code null} if the JSON is unusable.
     */
    @Nullable
    static BugseeNetworkEventImpl fromJson(JSONObject json) {
        if (json == null) return null;

        long ts = json.optLong("timestamp", 0L);
        if (ts <= 0L) ts = System.currentTimeMillis();

        String id = json.optString("id", "");
        String netType = json.optString("net_type", "web");
        String typeStr = json.optString("type", "");

        NetworkEventStage stage;
        WebSocketEventType wsType;
        if ("websocket".equalsIgnoreCase(netType)) {
            stage = NetworkEventStage.WebSocket;
            wsType = parseWsType(typeStr);
        } else {
            stage = parseStage(typeStr);
            wsType = null;
        }

        String method = nullIfEmpty(json.optString("method", ""));

        BugseeNetworkEventImpl ev = new BugseeNetworkEventImpl(ts, id, stage, wsType, method);
        ev.url = nullIfEmpty(json.optString("url", ""));
        ev.body = json.isNull("body") ? null : json.optString("body", "");
        ev.size = json.optLong("size", 0L);
        ev.responseCode = json.optInt("status", 0);
        ev.bodyAbsence = parseAbsenceReason(json.optString("no_body_reason", null));

        Object errObj = json.opt("error");
        if (errObj instanceof String) {
            ev.errorShort = (String) errObj;
        } else if (errObj instanceof JSONObject) {
            JSONObject errJson = (JSONObject) errObj;
            ev.errorShort = errJson.optString("error", null);
            String desc = errJson.optString("description", null);
            if (desc != null && !desc.isEmpty()) {
                ev.errorDescription = desc;
            }
        }

        JSONObject hdrObj = json.optJSONObject("headers");
        if (hdrObj != null) {
            HashMap<String, String> hdr = new HashMap<>();
            Iterator<String> it = hdrObj.keys();
            while (it.hasNext()) {
                String k = it.next();
                hdr.put(k, hdrObj.optString(k, ""));
            }
            ev.headers = hdr;
        }
        return ev;
    }

    private static String nullIfEmpty(String s) {
        return (s == null || s.isEmpty()) ? null : s;
    }

    private static NetworkEventStage parseStage(String s) {
        if (s == null) return NetworkEventStage.RequestCompleted;
        switch (s) {
            case "before":   return NetworkEventStage.RequestStarted;
            case "complete": return NetworkEventStage.RequestCompleted;
            case "redirect": return NetworkEventStage.Redirect;
            case "error":    return NetworkEventStage.RequestErrored;
            case "cancel":   // legacy JS value
            case "abort":    return NetworkEventStage.RequestAborted;
            case "timing":   return NetworkEventStage.RequestTimingsReceived;
            default:         return NetworkEventStage.RequestCompleted;
        }
    }

    private static WebSocketEventType parseWsType(String s) {
        if (s == null) return null;
        switch (s) {
            case "create":  return WebSocketEventType.Create;
            case "open":    return WebSocketEventType.Open;
            case "send":    return WebSocketEventType.Send;
            case "message": return WebSocketEventType.Message;
            case "close":   return WebSocketEventType.Close;
            case "error":   return WebSocketEventType.Error;
            default:        return null;
        }
    }

    private static NetworkBodyAbsenceReason parseAbsenceReason(String s) {
        if (s == null || s.isEmpty() || "null".equals(s)) return null;
        switch (s) {
            case "no_data":                  return NetworkBodyAbsenceReason.NoData;
            case "size_too_large":           return NetworkBodyAbsenceReason.SizeTooLarge;
            case "unsupported_content_type": return NetworkBodyAbsenceReason.UnsupportedContentType;
            case "no_content_type":          return NetworkBodyAbsenceReason.NoContentType;
            case "cant_read_data":           return NetworkBodyAbsenceReason.CantReadData;
            case "unsupported_charset":      return NetworkBodyAbsenceReason.UnsupportedCharset;
            case "encoded_content":          return NetworkBodyAbsenceReason.EncodedContent;
            default:                         return NetworkBodyAbsenceReason.None;
        }
    }

    // ------------------------------------------------------------------
    // NetworkEvent / Event implementation
    // ------------------------------------------------------------------

    @Override public long getTimestamp() { return timestamp; }
    @Override public String getId() { return id; }
    @Override public String getMechanism() { return "capacitor"; }
    @Override public String getMethod() { return method; }
    @Override public NetworkEventStage getNetworkEventType() { return stage; }
    @Override public WebSocketEventType getWebSocketEventType() { return wsType; }

    @Override public String getUrl() { return url; }
    @Override public void setUrl(String s) { this.url = s; }

    @Override public String getBody() { return body; }
    @Override public void setBody(String s) { this.body = s; }

    @Override public long getSize() { return size; }
    @Override public void setSize(long s) { this.size = s; }

    @Override public int getBodyByteSize() { return bodyByteSize; }
    @Override public void setBodyByteSize(int s) { this.bodyByteSize = s; }

    @Override public String getErrorShortMessage() { return errorShort; }
    @Override public void setErrorShortMessage(String s) { this.errorShort = s; }

    @Override public String getErrorDescription() { return errorDescription; }
    @Override public void setErrorDescription(String s) { this.errorDescription = s; }

    @Override public Map<String, String> getHeaders() { return headers; }
    @Override public void setHeaders(Map<String, String> m) { this.headers = m; }

    @Override public NetworkBodyAbsenceReason getBodyAbsenceReason() { return bodyAbsence; }
    @Override public void setBodyAbsenceReason(NetworkBodyAbsenceReason r) { this.bodyAbsence = r; }

    @Override public int getResponseCode() { return responseCode; }
    @Override public void setResponseCode(int c) { this.responseCode = c; }

    @Override public String getStatusText() { return statusText; }
    @Override public void setStatusText(String s) { this.statusText = s; }

    @Override public Map<String, Double> getTimings() { return timings; }
    @Override public void setTimings(Map<String, Double> t) { this.timings = t; }
}
