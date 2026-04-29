import { Capacitor } from "@capacitor/core";
import {
    Bugsee,
    BugseeLaunchOptions,
    Severity,
    VideoMode,
    VideoQuality,
} from "bugsee-capacitor";

import { groups, type ActionContext } from "./actions";
import { renderGroups, setStatus, showText } from "./ui";

import { TOKENS } from "./config";

// ---------------------------------------------------------------------------
// Eagerly launch Bugsee — fire this BEFORE the UI renders so the JS-side
// console / network / exception patches are in place by the time the user
// can interact with anything.
//
// We pick the platform-specific token at startup. On web we skip the launch
// entirely; the JS layer's no-op shim handles all calls gracefully without
// a launch.
// ---------------------------------------------------------------------------

const platform = Capacitor.getPlatform(); // 'ios' | 'android' | 'web'

function buildLaunchOptions(): BugseeLaunchOptions {
    const opts = new BugseeLaunchOptions();
    opts.reportingTriggerByShake = true;
    opts.reportingTriggerByScreenshot = true;
    opts.captureVideo = true;
    opts.captureScreenshot = true;
    opts.captureLogs = true;
    opts.detectAndReportCrash = true;
    opts.duration = 60;
    opts.captureVideoFrameRate = 30;
    opts.captureVideoMode = VideoMode.Fullscreen;
    opts.captureVideoQuality = VideoQuality.High;
    opts.reportingDefaultBugPriority = Severity.Medium;
    opts.reportingDefaultCrashPriority = Severity.Blocker;
    return opts;
}

async function autoLaunch(): Promise<void> {
    if (platform === "web") {
        setStatus(`platform: web (Bugsee SDK is native-only — skipping launch)`);
        return;
    }

    const token =
        platform === "ios" ? TOKENS.ios :
        platform === "android" ? TOKENS.android :
        "";

    if (!token || token.startsWith("<<")) {
        setStatus(
            `platform: ${platform} — token missing. ` +
            `Edit example/src/config.ts and rebuild.`,
            "warn"
        );
        return;
    }

    setStatus(`platform: ${platform} — launching Bugsee…`);
    try {
        await Bugsee.launch(token, buildLaunchOptions());
        setStatus(`platform: ${platform} — Bugsee launched ✓`, "ok");
    } catch (e) {
        setStatus(
            `platform: ${platform} — launch failed: ${(e as Error).message}`,
            "err"
        );
    }
}

// Kick the launch off as the very first thing this script does. The
// auto-launch is fire-and-forget intentionally: setupHandlers() inside
// launch() patches console / network / exception synchronously before
// the first await, so JS-side capture is in place even before native
// returns. Don't await — render the UI immediately so the test app
// stays interactive.
autoLaunch();

// ---------------------------------------------------------------------------
// UI bootstrap
// ---------------------------------------------------------------------------

const actionsHost = document.getElementById("actions") as HTMLElement;

const ctx: ActionContext = {
    log: (...parts: unknown[]) => {
        showText(parts.map(String).join(" "));
    },
};

renderGroups(actionsHost, groups, ctx);

// Inline payment-form widget styles — kept here so style.css stays focused
// on the action-list chrome.
const paymentStyle = document.createElement("style");
paymentStyle.textContent = `
#payment-form { background:#fafbfc; border-radius:8px; padding:12px; color:#1f2328; }
#payment-form h3 { margin:0 0 10px 0; font-size:14px; }
#payment-form .row { margin-bottom:8px; }
#payment-form .row.split { display:flex; gap:8px; }
#payment-form .row.split label { flex:1; }
#payment-form label { display:block; font-size:12px; color:#57606a; }
#payment-form label > span { display:block; margin-bottom:4px; }
#payment-form input { width:100%; padding:8px 10px; border:1px solid #d0d7de; border-radius:6px; font-size:14px; background:#fff; color:#1f2328; }
#payment-form button { margin-top:6px; }
.payment-result { margin-top:8px; color:#117a3a; font-size:13px; min-height:16px; }
`;
document.head.appendChild(paymentStyle);
