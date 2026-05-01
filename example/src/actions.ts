import {
    Bugsee,
    BugseeLaunchOptions,
    FrameRate,
    LogLevel,
    Severity,
    VideoMode,
    VideoQuality,
} from "bugsee-capacitor";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import { Capacitor } from "@capacitor/core";
import {
    hidePaymentForm,
    showMap,
    showPaymentForm,
    showPhoto,
    secureRectFor,
} from "./ui";
import { TOKENS } from "./config";

function platformToken(): string {
    const platform = Capacitor.getPlatform();
    if (platform === "ios") return TOKENS.ios;
    if (platform === "android") return TOKENS.android;
    return "";
}

export interface ActionContext {
    log(...parts: unknown[]): void;
}

export interface Action {
    label: string;
    hint?: string;
    run: (ctx: ActionContext) => unknown | Promise<unknown>;
}

export interface ActionGroup {
    name: string;
    actions: Action[];
}

// ----------------------------------------------------------------------------
// Lifecycle
// ----------------------------------------------------------------------------

const lifecycle: Action[] = [
    {
        label: "Re-launch (full options)",
        hint: "Re-runs Bugsee.launch with the same hardcoded token + every option set.",
        run: async () => {
            const token = platformToken();
            if (!token || token.startsWith("<<")) {
                throw new Error(
                    "No platform token configured. Edit example/src/config.ts."
                );
            }
            const opts = new BugseeLaunchOptions();
            opts.reportingTriggerByShake = true;
            opts.reportingTriggerByScreenshot = true;
            opts.captureVideo = true;
            opts.captureScreenshot = true;
            opts.captureLogs = true;
            opts.detectAndReportCrash = true;
            opts.duration = 60;
            opts.captureVideoFrameRate = FrameRate.High;
            opts.captureVideoMode = VideoMode.Fullscreen;
            opts.captureVideoQuality = VideoQuality.High;
            opts.reportingDefaultBugPriority = Severity.Medium;
            opts.reportingDefaultCrashPriority = Severity.Blocker;
            await Bugsee.launch(token, opts);
            return "launched";
        },
    },
    {
        label: "Relaunch",
        hint: "Restarts capture with default options.",
        run: () => Bugsee.relaunch(new BugseeLaunchOptions()),
    },
    {
        label: "Stop",
        run: () => Bugsee.stop(),
    },
    {
        label: "Start blackout",
        hint: "Blanks video + drops touches.",
        run: () => Bugsee.startBlackout(),
    },
    {
        label: "End blackout",
        run: () => Bugsee.endBlackout(),
    },
    {
        label: "Is Bugsee launched? (probe)",
        hint: "Asks the native SDK for its current launch state.",
        run: () => Bugsee.isLaunched(),
    },
];

// ----------------------------------------------------------------------------
// Logs
// ----------------------------------------------------------------------------

const logs: Action[] = [
    { label: "Bugsee.log — Verbose", run: () => Bugsee.log("hello (verbose)", LogLevel.Verbose) },
    { label: "Bugsee.log — Debug",   run: () => Bugsee.log("hello (debug)",   LogLevel.Debug) },
    { label: "Bugsee.log — Info",    run: () => Bugsee.log("hello (info)",    LogLevel.Info) },
    { label: "Bugsee.log — Warning", run: () => Bugsee.log("hello (warning)", LogLevel.Warning) },
    { label: "Bugsee.log — Error",   run: () => Bugsee.log("hello (error)",   LogLevel.Error) },
    {
        label: "console.log() (auto-captured)",
        hint: "Goes through the JS console patcher → Bugsee.log",
        run: () => { console.log("captured via console.log:", { ts: Date.now() }); return "ok"; },
    },
    {
        label: "console.warn() (auto-captured)",
        run: () => { console.warn("captured via console.warn"); return "ok"; },
    },
    {
        label: "console.error() (auto-captured)",
        run: () => { console.error("captured via console.error"); return "ok"; },
    },
];

// ----------------------------------------------------------------------------
// Events / traces
// ----------------------------------------------------------------------------

const events: Action[] = [
    { label: "Event (no params)", run: () => Bugsee.event("user_clicked_x") },
    {
        label: "Event (with params)",
        run: () => Bugsee.event("checkout_started", { itemCount: 3, currency: "USD" }),
    },
    { label: "Trace — string", run: () => Bugsee.trace("currentScreen", "Home") },
    { label: "Trace — number", run: () => Bugsee.trace("cartTotal", 42.5) },
    { label: "Trace — object", run: () => Bugsee.trace("user", { id: "u-123", plan: "pro" }) },
    {
        label: "Register top view",
        hint: "Sets ___cordovaview trace for backend top-screen tracking.",
        run: () => Bugsee.registerTopView("ExampleAppMainScreen"),
    },
];

// ----------------------------------------------------------------------------
// Reporting
// ----------------------------------------------------------------------------

const reporting: Action[] = [
    {
        label: "Upload silent",
        hint: "Submits a report without showing UI.",
        run: () => Bugsee.upload("Silent test", "Submitted from example app", Severity.Medium),
    },
    {
        label: "Show report dialog",
        run: () => Bugsee.showReportDialog(),
    },
    {
        label: "Show report dialog (prefilled)",
        run: () => Bugsee.showReportDialog("Quick test", "Spotted via example app", Severity.High),
    },
    {
        label: "Show feedback UI",
        hint: "Android requires bugsee-android-feedback extension.",
        run: () => Bugsee.showFeedbackUI(),
    },
    {
        label: "Set feedback greeting",
        run: () => Bugsee.setDefaultFeedbackGreeting("Hi! How can we improve?"),
    },
];

// ----------------------------------------------------------------------------
// Attributes
// ----------------------------------------------------------------------------

const attributes: Action[] = [
    {
        label: "Set attribute (string)",
        run: () => Bugsee.setAttribute("preferredLang", "en-US"),
    },
    {
        label: "Set attribute (number)",
        run: () => Bugsee.setAttribute("loyaltyPoints", 1280),
    },
    {
        label: "Set attribute (object)",
        run: () => Bugsee.setAttribute("device", { model: "Pixel 7", carrier: "T-Mobile" }),
    },
    {
        label: "Get attribute (preferredLang)",
        run: () => Bugsee.getAttribute("preferredLang"),
    },
    {
        label: "Clear attribute (preferredLang)",
        run: () => Bugsee.clearAttribute("preferredLang"),
    },
    {
        label: "Clear all attributes",
        run: () => Bugsee.clearAllAttributes(),
    },
];

// ----------------------------------------------------------------------------
// User identifier (replaces 6.x setEmail/getEmail/clearEmail)
// ----------------------------------------------------------------------------

const userIdentifier: Action[] = [
    {
        label: "Set user identifier",
        run: () => Bugsee.setUserIdentifier("alice@example.com"),
    },
    {
        label: "Get user identifier",
        run: () => Bugsee.getUserIdentifier(),
    },
    {
        label: "Clear user identifier",
        run: () => Bugsee.clearUserIdentifier(),
    },
];

// ----------------------------------------------------------------------------
// Exceptions
// ----------------------------------------------------------------------------

const exceptions: Action[] = [
    {
        label: "Log handled exception",
        run: () => {
            try {
                throw new Error("Handled exception from example app");
            } catch (e) {
                Bugsee.logException(e);
            }
            return "logged";
        },
    },
    {
        label: "Throw uncaught (delayed 50 ms)",
        hint: "Caught by window.onerror → reported as a crash.",
        run: () => {
            setTimeout(() => { throw new Error("Uncaught from example app"); }, 50);
            return "scheduled";
        },
    },
    {
        label: "Reject a Promise (unhandled)",
        run: () => {
            Promise.reject(new Error("Unhandled promise rejection from example app"));
            return "rejected (no awaiter)";
        },
    },
    {
        label: "TypeError edge case",
        run: () => {
            try {
                const o: { x?: { y?: number } } = {};
                // Force a TypeError.
                (o.x as any).y = 1;
            } catch (e) {
                Bugsee.logException(e);
            }
            return "logged";
        },
    },
];

// ----------------------------------------------------------------------------
// Network — exercises the JS-side XHR / fetch / WebSocket capture path
// ----------------------------------------------------------------------------

const network: Action[] = [
    {
        label: "Fetch — GET 200",
        run: async () => {
            const r = await fetch("https://httpbin.org/get");
            return { status: r.status, ok: r.ok };
        },
    },
    {
        label: "Fetch — GET 404",
        run: async () => {
            const r = await fetch("https://httpbin.org/status/404");
            return { status: r.status, ok: r.ok };
        },
    },
    {
        label: "Fetch — network error",
        run: async () => {
            try {
                await fetch("https://this-host-does-not-exist.invalid/");
                return "(unexpectedly succeeded)";
            } catch (e) {
                return `caught: ${(e as Error).message}`;
            }
        },
    },
    {
        label: "Fetch — POST JSON",
        run: async () => {
            const r = await fetch("https://httpbin.org/post", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ hello: "world", ts: Date.now() }),
            });
            return { status: r.status };
        },
    },
    {
        label: "XHR — GET 200",
        run: () => new Promise<{ status: number }>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open("GET", "https://httpbin.org/get");
            xhr.onload = () => resolve({ status: xhr.status });
            xhr.onerror = () => reject(new Error("xhr error"));
            xhr.send();
        }),
    },
    {
        label: "WebSocket — open / send / close",
        hint: "Connects to echo.websocket.events.",
        run: () => new Promise<string>((resolve, reject) => {
            const ws = new WebSocket("wss://echo.websocket.events");
            const log: string[] = [];
            ws.onopen = () => { log.push("open"); ws.send("hello"); };
            ws.onmessage = (e) => { log.push(`message: ${String(e.data).slice(0, 60)}`); ws.close(); };
            ws.onclose = () => { log.push("close"); resolve(log.join(" → ")); };
            ws.onerror = () => reject(new Error("ws error"));
            setTimeout(() => { try { ws.close(); } catch {} }, 5000);
        }),
    },
    {
        label: "Set network filter — drop all",
        hint: "All subsequent network events are dropped.",
        run: () => { Bugsee.setNetworkFilter(() => null); return "filter installed"; },
    },
    {
        label: "Clear network filter",
        run: () => { Bugsee.setNetworkFilter(null as any); return "filter cleared"; },
    },
];

// ----------------------------------------------------------------------------
// Secure rectangles + view hierarchy
// ----------------------------------------------------------------------------

const secureRects: Action[] = [
    {
        label: "Add secure rect (100,100 200x80)",
        run: () => Bugsee.addSecureRect(100, 100, 200, 80),
    },
    {
        label: "Remove secure rect (100,100 200x80)",
        run: () => Bugsee.removeSecureRect(100, 100, 200, 80),
    },
    {
        label: "Get all secure rects",
        run: () => Bugsee.getAllSecureRects(),
    },
    {
        label: "Remove all secure rects",
        run: () => Bugsee.removeAllSecureRects(),
    },
    {
        label: "Capture view hierarchy now",
        hint: "Triggers the SDK's vh capture; on Android it calls back into the wrapper.",
        run: () => { Bugsee.captureViewHierarchy(); return "requested"; },
    },
];

// ----------------------------------------------------------------------------
// Camera + Map (exercise complex DOM + image data flowing through the WebView)
// ----------------------------------------------------------------------------

const cameraAndMap: Action[] = [
    {
        label: "Take photo (Camera)",
        hint: "@capacitor/camera. Configure NSCameraUsageDescription / Android permissions.",
        run: async () => {
            const photo = await Camera.getPhoto({
                quality: 80,
                resultType: CameraResultType.DataUrl,
                source: CameraSource.Prompt,
                allowEditing: false,
            });
            if (photo.dataUrl) {
                showPhoto(photo.dataUrl);
                return `${photo.format ?? "image"} — ${Math.round(photo.dataUrl.length / 1024)} KB`;
            }
            return "no image";
        },
    },
    {
        label: "Show map (Leaflet)",
        hint: "Renders a complex DOM for view hierarchy testing.",
        run: () => {
            showMap();
            return "map mounted in result panel";
        },
    },
    {
        label: "Capture VH after map shown",
        hint: "Run after 'Show map' to capture the rich DOM via the wrapper's vh handler.",
        run: () => { Bugsee.captureViewHierarchy(); return "vh requested"; },
    },
];

// ----------------------------------------------------------------------------
// Payment form — exercises secure-rectangle obscuring on video.
//
// The form shows realistic card-number / expiry / CVC / cardholder
// inputs. Type into them with a Bugsee recording running, then
// "Secure …" actions register screen rectangles via Bugsee.addSecureRect
// over the live input bounds. Re-record afterwards: the secure rects
// should appear blacked out in the captured video.
// ----------------------------------------------------------------------------

const payment: Action[] = [
    {
        label: "Show payment form",
        hint: "Renders a fake checkout — type into the fields, then come back here.",
        run: () => { showPaymentForm(); return "payment form mounted in result panel"; },
    },
    {
        label: "Hide payment form",
        run: () => { hidePaymentForm(); return "payment form removed"; },
    },
    {
        label: "Secure card-number field",
        hint: "Measures the live <input> rect and calls Bugsee.addSecureRect.",
        run: () => {
            const r = secureRectFor("payment-cc-number");
            if (!r) throw new Error("Show the payment form first");
            Bugsee.addSecureRect(r.x, r.y, r.width, r.height);
            return r;
        },
    },
    {
        label: "Secure CVC field",
        run: () => {
            const r = secureRectFor("payment-cc-cvc");
            if (!r) throw new Error("Show the payment form first");
            Bugsee.addSecureRect(r.x, r.y, r.width, r.height);
            return r;
        },
    },
    {
        label: "Secure all sensitive fields",
        run: () => {
            const ids = ["payment-cc-number", "payment-cc-expiry", "payment-cc-cvc"];
            const rects = ids.map((id) => secureRectFor(id)).filter(Boolean) as
                { x: number; y: number; width: number; height: number }[];
            if (!rects.length) throw new Error("Show the payment form first");
            for (const r of rects) Bugsee.addSecureRect(r.x, r.y, r.width, r.height);
            return rects;
        },
    },
    {
        label: "Remove all secure rects",
        run: () => Bugsee.removeAllSecureRects(),
    },
];

// ----------------------------------------------------------------------------
// Misc
// ----------------------------------------------------------------------------

const misc: Action[] = [
    {
        label: "Set keyboard visibility — hidden",
        run: () => Bugsee.setKeyboardVisibility(false),
    },
    {
        label: "Set keyboard visibility — visible",
        run: () => Bugsee.setKeyboardVisibility(true),
    },
    {
        label: "Set log filter — drop debug+verbose",
        run: () => {
            Bugsee.setLogFilter((evt) =>
                evt.level === LogLevel.Debug || evt.level === LogLevel.Verbose ? null : evt
            );
            return "filter installed";
        },
    },
    {
        label: "Clear log filter",
        run: () => { Bugsee.setLogFilter(null); return "filter cleared"; },
    },
];

// ----------------------------------------------------------------------------

export const groups: ActionGroup[] = [
    { name: "Lifecycle",        actions: lifecycle },
    { name: "Logs",             actions: logs },
    { name: "Events & traces",  actions: events },
    { name: "Reporting",        actions: reporting },
    { name: "Attributes",       actions: attributes },
    { name: "User identifier",  actions: userIdentifier },
    { name: "Exceptions",       actions: exceptions },
    { name: "Network",          actions: network },
    { name: "Secure areas + VH",actions: secureRects },
    { name: "Camera & Map",     actions: cameraAndMap },
    { name: "Payment (secure-fields test)", actions: payment },
    { name: "Misc",             actions: misc },
];
