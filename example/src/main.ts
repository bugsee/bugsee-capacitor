import { Capacitor } from "@capacitor/core";
import {
    Bugsee,
    BugseeLaunchOptions,
    FrameRate,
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
    // FrameRate is an SDK enum (Low=1, Medium=2, High=3); raw fps
    // numbers are NOT accepted — the wrapper coerces unknown values
    // to null and the SDK falls back to its default.
    opts.captureVideoFrameRate = FrameRate.High;
    opts.captureVideoMode = VideoMode.V2;
    opts.captureVideoQuality = VideoQuality.High;
    opts.reportingDefaultBugPriority = Severity.Medium;
    opts.reportingDefaultCrashPriority = Severity.Blocker;

    // Bugsee SDK has an undocumented internal "$$DEBUG" key that
    // enables verbose runtime logging. Useful while wiring the
    // wrapper up; remove for production.
    //
    // The SDK logs under per-class tags (BugseeOptionsFactory,
    // ReportUploadExecutor, BugseeCaptureSourceLogSystem, …) — there
    // is no single "Bugsee" tag. Filter with
    //
    //     adb logcat | grep -iE 'bugsee'
    //
    // (case-insensitive line match, NOT a `-s Bugsee` filter).
    opts.setCustomOption("com.bugsee.option.$$DEBUG", true);
    opts.setCustomOption("com.bugsee.option.$$ENDPOINT", "https://apidev.bugsee.com");

    return opts;
}

/** Truncate a token for display so we can dump it in status messages safely. */
function preview(token: string): string {
    if (!token) return "(empty)";
    if (token.length <= 12) return JSON.stringify(token);
    return JSON.stringify(token.slice(0, 6) + "…" + token.slice(-4));
}

async function autoLaunch(): Promise<void> {
    if (platform === "web") {
        setStatus(`platform: web — Bugsee SDK is native-only, skipping launch`);
        return;
    }

    const token =
        platform === "ios" ? TOKENS.ios :
            platform === "android" ? TOKENS.android :
                "";

    // Always log to the console so the value shows up in `adb logcat`
    // (or Xcode's Console / Safari Web Inspector) — useful when the
    // bundle is stale and the user doesn't realise their token edit
    // didn't make it into the build.
    //
    // `isPluginAvailable("Bugsee")` returning false means the native
    // side never registered our plugin — usually a stale `cap sync`
    // or a missing `npx cap add ios|android`. Returning true means
    // the JS↔native bridge will deliver our calls.
    const pluginAvailable = Capacitor.isPluginAvailable("Bugsee");
    console.info(
        `[bugsee-example] platform=${platform} ` +
        `pluginAvailable=${pluginAvailable} ` +
        `token=${preview(token)}`
    );

    if (!pluginAvailable) {
        setStatus(
            `platform: ${platform} — Bugsee plugin not registered with Capacitor. ` +
            `Run \`npx cap sync ${platform}\` after the npm build.`,
            "err"
        );
        return;
    }

    if (!token) {
        setStatus(
            `platform: ${platform} — TOKENS.${platform} is empty in config.ts.`,
            "warn"
        );
        return;
    }

    if (token.startsWith("<<")) {
        setStatus(
            `platform: ${platform} — placeholder token still bundled (${preview(token)}). ` +
            `Edit example/src/config.ts, then run \`npm run sync\` (or \`npm run ${platform}\`) ` +
            `to rebuild the JS bundle and copy it into the native app.`,
            "warn"
        );
        return;
    }

    setStatus(`platform: ${platform} — launching Bugsee with ${preview(token)}…`);
    try {
        console.info("[bugsee-example] calling Bugsee.launch …");
        await Bugsee.launch(token, buildLaunchOptions());
        console.info("[bugsee-example] Bugsee.launch resolved");

        // Probe the native SDK's view of "launched". A false here when
        // the launch promise resolved cleanly means the native call
        // was a silent no-op (most often: host app missing the
        // `com.bugsee.android.gradle` plugin block).
        const launched = await Bugsee.isLaunched();
        console.info(`[bugsee-example] Bugsee.isLaunched()=${launched}`);

        if (launched) {
            setStatus(`platform: ${platform} — Bugsee launched ✓ (${preview(token)})`, "ok");
        } else {
            setStatus(
                `platform: ${platform} — launch resolved but native SDK reports launched=false. ` +
                `Verify the gradle plugin block + token validity.`,
                "warn"
            );
        }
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
