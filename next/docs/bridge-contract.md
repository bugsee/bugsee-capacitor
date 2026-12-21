# Bridge contract (JS <-> native), phase 1

Owner: orchestrator. Work packages implement this; they do not change it. A needed change is reported back, not made.
Scope: only what the wrapper itself exchanges with the SDK (layer 2 in `design.md`). The customer-facing API is a later phase and is NOT here.

Plugin name registered with Capacitor: `BugseeWrapperBridge`.

## Current normative summary (read this first)

The amendments below (A1-A30) are kept as the decision history. Where a base passage or an older amendment disagrees with this summary, **this summary and the latest amendment win**; superseded passages are labelled where they stand.

- **Reject codes** are `bugsee.<operation>.<reason>`, `<reason>` in the closed set `invalid | unavailable | failed | stale` (`stale` for `publishSecureRectangles` only); never native text or a user value.
- **Page protocol (A21, A25, A26).** Native keeps a page generation (starts at 1) that bumps at document COMMIT (iOS: document-start script and bfcache `pageshow`; Android: `onPageCommitVisible`, falling back to navigation start on API 22 or a custom client) and at renderer loss. `getStatus` returns `{status, page}`. A publish carries `page`; a stale one is rejected `stale`, stores nothing, and (for `main`) marks `main` unknown and emits `pageChanged`. On `pageChanged` or a `stale` reject, JS re-reads the token, `invalidateAll()`s and republishes, paced by capped backoff. No `claim` field exists.
- **Secure rectangles (A8, A9, A19, A23, A24).** JS sends CSS-pixel rectangles, `dpr` and `viewportScale` (null when unknown), at most 4096 per publish (JS collapses a larger set into covering rectangles). Native converts (Android physical pixels, iOS screen points through the fixed coordinate space) BEFORE rounding outward, clamps, and reads origin/display from a snapshot sampled on the UI/main thread (never from a view on the capture thread). Fail closed: unknown origin, missing/zero `dpr`, `viewportScale != 1`, a density mismatch (Android 0.5%, iOS 5%), an `invalid` publish for a readable `main` surface and page, or an over-cap publish each serve one display/screen-bounds rectangle. The 4096 cap on a single PUBLISH (rejected `invalid`, fail closed) is distinct from the iOS OUTPUT cap: two surfaces that are each accepted (each within 4096) can still produce a deduplicated served set of more than 4096 rectangles (a surface with an unknown origin contributes the screen rectangle on top of `main`'s rectangles); iOS then serves exactly one screen rectangle instead of the set. That is not a rejection of either publish. A non-`main` surface never creates a lane from a stale or invalid publish. `releaseSecureSurface` removes a non-`main` lane; releasing `main` (which carries no page token) leaves it unknown, so a late release never uncovers the current page.
- **Startup (Android hold).** `wrapper-hold` blacks out every display until JS calls `wrapperReady` after the main set was accepted; native never releases it on its own timer. iOS has no hold.
- **Launch (A27).** `launch` requires an explicit `capture.crash-signals` (no default exists); it rejects `failed` only for a refusal the SDK makes synchronously; lifecycle events are the source of truth for whether the SDK is running.
- **Lifecycle.** Events are forwarded with the `com.bugsee.lifecycle.` prefix stripped; native buffers up to 32 until JS attaches; `getStatus` is the catch-up.
- **Filtering.** Every channel submit is filtered by the customer's native filter afterwards (`requiresFiltering` is always true); the wrapper installs nothing in the public filter slots.

## Rules for every method
- One object argument. Nested/structured payloads cross as a **JSON text string** in one field (the safe default until a device test shows both bridges keep nulls). The JS side replaces lone UTF-16 surrogates with U+FFFD in keys and values before `JSON.stringify`.
- Native parses JSON with the platform parser, maps `NSNull` / `JSONObject.NULL` to "null", and treats a malformed payload as a validation failure.
- **Rejects carry a stable code only**: `{ code: "bugsee.<operation>.<reason>" }` where `<reason>` is one of `invalid`, `unavailable`, `failed`, or (for `publishSecureRectangles` ONLY, A21) `stale`. The set is closed: TS, Android and iOS must each define exactly these four, and a cross-package test compares them with this line. `stale` is a signal, not an error: JS must treat it differently from `invalid`/`failed` (re-read the page token, A21) and must never collapse it into a generic failure. No native error text, no user value, no file path, ever. Logs follow the same rule: the operation name or the exception class only.
- Methods that mutate state another call reads are ordered by JS call order; native must not queue them behind a different queue than the calls that read them. Phase 1 methods are all promise-returning plugin calls; the ordering of fire-and-forget versus returning calls is checked later on a device.
- Android: methods are thread-safe, run on the bridge thread. iOS: only `launch` and `stop` hop to main: inline if already on main, otherwise `dispatch_sync` is FORBIDDEN from the bridge queue; use an asynchronous hop and resolve from inside it. Channel submit, filter plumbing, data replies and secure-rectangle publishes never hop.

## Identity
Exactly one string constant per platform and one in TS holds the wrapper type. PROVISIONAL value: `capacitor` (the owner has not confirmed the type string). A root test asserts the three copies agree.

Native registers `type` + `version` (compile-time constants, version from `package.json` via build step or a constant guarded by a test) at the earliest possible moment: Android in the early provider's `onExtensionCreate()`, iOS at plugin load. `context` is empty until JS refines it.

`setWrapperInfo({ json })` — json: `{ "type": string, "version": string, "build": string, "context": { [k: string]: string } }`
- Missing/empty facts become `"unknown"`. Non-string context values are dropped.
- Builds a NEW wrapper object (reference identity matters), calls `setWrapper`, and stores the channel that arrives from `onWrapperChannelAvailable` in a volatile/atomic field that the forwarders read, replacing the previous one. Registration of the first and any later wrapper is serialised by one lock. Region/secure-rectangle state lives OUTSIDE the wrapper object.
- Resolves `{}`.

## SDK lifecycle (thin; needed so the wrapper can be exercised)
- `launch({ token: string, optionsJson: string })`. `optionsJson` is a JSON object of `com.bugsee.option.*` keys, forwarded verbatim after gating by the generated options allow-list per platform. **It MUST contain `com.bugsee.option.capture.crash-signals`; if absent, reject `bugsee.launch.invalid`.** (Owner has not chosen a default mask; none is invented.) iOS additionally sets launch option `wrapper_info` with `type` = the wrapper type. Android: native crash artefact is declared.
- `stop({})`.
- Both resolve `{}`.

## Lifecycle events: native -> JS
Event name `lifecycle` via `notifyListeners`: `{ name: string, data: string | null }`
- `name` = the SDK's event name with the `com.bugsee.lifecycle.` prefix stripped once, natively. Unrecognised names are forwarded unchanged. `data` is JSON text or null.
- Delivered off the main thread on both platforms; do not assume a thread. A lifecycle event is never evidence that a report exists.
- Only `Launching`/`Launched`/`Stopping`/`Stopped` are status transitions; that derivation is JS-side.

## Channel submit: JS -> native. Native forwards to the stored channel, always going through the wrapper channel, never a public API.
All three are dropped silently by the SDK before launch / after stop; native must not throw for that.
- `channelLog({ tag: string, message: string, level: number, source: number, timestamp: number })` — `source` missing/invalid resolved to `Custom` natively; `timestamp` of `-1` means "now"; any other value is on the SDK clock. If the pinned SDK lacks the five-argument form the four-argument form is used; it does not here but the check stays reflective.
- `channelNetworkEvent({ json: string })` — always `requiresFiltering = true`. On iOS the event is built with the public initializer, never the factory's `createNetworkEvent` (its result is nullable). During iOS `Launching` network events are dropped by the SDK: JS holds them until `Launched`.
- `channelBreadcrumb({ json: string, requiresFiltering: boolean })` — levels cross as the shared lowercase names (`debug|info|warning|error|fatal`) and are mapped by name from the SDK's own enum symbols and tested. The timestamp rules of A3 apply.
- `channelNow({})` -> `{ ms: number }` — the SDK clock (`currentTimeMillis`).

These methods run the customer's native filter afterwards (because `requiresFiltering = true`); wrapper-owned filter getters are NOT shipped, so the wrapper installs nothing in the public filter slots (see design: the console-echo drop is deferred).

## Data requests: native -> JS and back
- Native receives `requestData(type, ...)` from the SDK and emits event `dataRequest`: `{ id: string, type: string }`. It never blocks the SDK thread and never waits on main for JS.
- JS replies `dataReply({ id: string, hasPayload: boolean, payload: string })`. `hasPayload=false` is the "null" answer. A reply after the deadline is discarded.
- Native starts a 450 ms deadline timer off main at request time; on expiry it answers the SDK `null` itself and forgets the id. An unknown `type` is answered `null` natively without involving JS. Always answers; never throws.
- Android: the SDK API is callback-based (`requestData(String, DataRequestResultCallback)`); iOS: the block-based equivalent.

## Secure rectangles: JS -> native
JS owns the per-owner registry and publishes only the per-surface, per-display UNION, only when the union OR the page scale (`dpr`, `viewportScale`) changed (a scale change alone, such as a pinch zoom, MUST republish so native can apply its fail-closed rule), and the first publish for a surface/display always crosses even if empty.
- `publishSecureRectangles({ json: string })` — json: `{ "surface": string, "display": number, "rects": [[left, top, right, bottom], ...] }`, coordinates in **CSS pixels relative to that web view's viewport origin**, right/bottom exclusive.
- `releaseSecureSurface({ surface: string, page?: number })` — forgets that surface; makes its lane unknown again. `page` is the token the release was issued under; when present and not the current page, native ignores a release of a non-`main` surface (an old page's late or retried release must not remove the current page's lane of the same name). A release without `page` keeps the plain behaviour; `main` always becomes unknown.
- Native owns everything unit- and origin-related: per-call scale (iOS points; Android physical pixels, density read per call), the surface's origin in the window read at pull time [SUPERSEDED by A9 and A23: origin and display are sampled on the UI/main thread into a snapshot that the capture thread reads, and iOS converts to SCREEN space], conversion BEFORE rounding outward (floor l/t, ceil r/b), clamping to the display, the version contract per display that moves on any change of rectangles, origin or scale and does not move on a no-op write, immutable published snapshots, state outside the wrapper object, and **fail closed**: a surface whose origin is unknown is served as one display-bounds rectangle until read. Buffer format: `[version, count, l, t, r, b, ...]`; Android `int[]`, iOS little-endian `int32` `NSData`.
- Android additionally adopts the startup hold: manifest meta-data `com.bugsee.wrapper-hold=true` (in the plugin's own AndroidManifest) blacks out every display until native calls the channel's `onWrapperReady()`. Native calls it ONLY when JS calls `wrapperReady({})` (below). Native never releases the hold on its own timer: a JS side that never answers stays blacked out, which is the fail-closed outcome. The SDK logs a warning while the hold is in force.
- `wrapperReady({})` — JS tells native the initial secure set for the main surface is published. Idempotent. iOS has no hold: it resolves `{}` and does nothing.

## Report handlers (phase 1: pass-through only)
Native registers report handlers through the wrapper object and ALWAYS completes them: in every case, including `isTerminating == true` and when JS is not available. Forwarding to JS and the report proxy are a later phase. No edit to a report is made in phase 1.

## Native-side files the contract implies
- Android: the early provider is named `WrapperEarlyRegistrationProvider`: it must not match `^.*\.Bugsee[A-Za-z0-9_]+InitProvider$` and must not be any of the nine class names the 4.1.1 plugin strips. `initOrder="200"`, extends `BugseeExtensionInitProviderBase`, calls `Bugsee.setWrapper` from `onExtensionCreate()`.
- iOS: registration at plugin load, before any `launch`.

---

## Amendments (2026-11-30, after the first review round). These are part of the contract.

**A1. Status query.** `getStatus({})` -> `{ status: "launching" | "launched" | "stopping" | "stopped" | "unknown" }`. Native records the last Launching/Launched/Stopping/Stopped transition it saw (the wrapper is registered early, so it sees every transition of the process); `unknown` means none seen yet. JS calls it right after subscribing to `lifecycle` and seeds its status, so a late subscriber (WebView reload, renderer recovery) does not hold output forever. Native may additionally buffer up to 32 lifecycle events before JS attaches and replay them.

**A2. `channelNetworkEvent` json schema.** Object, unknown fields rejected as `invalid`:
`stage` (required string: the SDK's own network-event stage names, i.e. Android `NetworkEvent.NetworkEventStage` strings; native maps by name and rejects an unknown one), `id` (string), `timestamp` (number, SDK clock; `<= 0` or absent means "SDK stamps now"), `mechanism` (string), `method` (string), `url` (string), `redirectedUrl` (string), `headers` (object string -> string), `body` (string), `size` (number), `bodyByteSize` (number), `bodyAbsenceReason` (string), `responseCode` (number), `statusText` (string), `errorShortMessage` (string), `errorDescription` (string), `timings` (object), `webSocketEventType` (string, SDK's own names). Fields an SDK has no slot for are ignored on that platform, never an error. `requiresFiltering` is always true and is not a parameter.

**A3. `channelBreadcrumb` json schema and rules.** `{ category: string, message: string, type: string, level: "debug"|"info"|"warning"|"error"|"fatal", timestamp?: number, data?: object }` (category, message, type, level required). `requiresFiltering` is NOT a parameter: native always sends `true` (so the app's native filter always runs). A `timestamp` that is absent, `<= 0` or later than now means native builds the crumb so the SDK stamps it now; otherwise it is on the SDK clock. Level names map to each SDK's enum by name from symbols (iOS has no fatal: stored as error). The `channelBreadcrumb` method keeps accepting a `requiresFiltering` field only so old callers parse; native ignores it.

**A4. Log numbers.** `level` and `source` are the SDKs' raw values (Android `LogLevel.fromRawValue`, `LogSource.fromRawValue`; Error=1..Verbose=5; sources Unknown=0, StdOut=1, StdErr=2, WebView=5, Custom=98). Native resolves a missing/unknown source to Custom. JS validates level as an integer 1..5 and drops anything else.

**A5. Surface names.** The Capacitor WebView that hosts the app is the surface named exactly `"main"`. Any other surface id (a second webview, a modal) is caller-chosen and is an UNKNOWN ORIGIN (served as one display-bounds rectangle) until native binds it. `releaseSecureSurface` removes a non-`main` lane and leaves `main` unknown; a lane without rectangles contributes nothing.

**A6. Misc.** `channelNow` rejects `bugsee.channelNow.unavailable` while no channel exists; JS treats that as "clock unreadable" (stamp -1 / 0 per A3). Native submits are silently dropped by the SDK outside Launching/Launched, so JS does not submit during `stopping`. `wrapperReady` is idempotent and safe before `launch`; it never rejects for a missing channel: native remembers the call and releases the startup hold on every channel (including a replacement) as it arrives, so a call made before the SDK delivered a channel is not lost.

**A7. Filters (JS) and held output.** An event produced before the SDK accepts data is held RAW and runs through the JS filter current at flush time (fail closed), so a redaction installed after the line was logged but before `launch` still applies.

## Amendments, second batch (2026-11-30, Android review). Supersede conflicting earlier text.

**A8. Secure-rectangle publish carries the page scale; native fails closed.** `publishSecureRectangles` json becomes `{ "surface": string, "display": number (advisory, may be ignored), "dpr": number, "viewportScale": number, "rects": [[l,t,r,b],...] }`. JS fills `dpr = window.devicePixelRatio` and `viewportScale = window.visualViewport?.scale ?? 1` at measurement time. Native converts: Android physical px = css x `dpr`; iOS points = css x (`dpr` / the screen scale), which is 1 at page zoom 1. If `dpr` is missing or <= 0, or `viewportScale != 1` (pinch zoom: the measured rectangles are not in layout-viewport space), native serves that surface FAIL CLOSED (one display-bounds rectangle) until a good publish arrives. This replaces the "CSS px = dp" assumption.

**A9. Origin and display are native samples, not JS inputs and not read on the capture thread.** Native keeps a latest sample of each bound surface's on-screen origin AND the display it is on, taken on the UI/main thread (Android: OnPreDraw/OnGlobalLayout listener; iOS: main-thread layout hook) into a volatile/atomic snapshot; the SDK pull (capture thread) reads only the snapshot. A detached or never-sampled view is UNKNOWN origin => fail closed. The `display` field JS sends is advisory and ignored for the bound main surface: the display comes from the view. This supersedes "origin read at pull time" in the first contract text.

**A10. Reload and renderer loss fail closed.** On page navigation/reload start and on WebView renderer/web-content process loss, native marks the `main` surface's lanes UNKNOWN (served as one display-bounds rectangle) until the next successful publish from the new page. (Android: WebViewListener `onPageStarted` and renderer-gone; iOS: the equivalent hook the Capacitor WKWebView exposes; if none exists, report the gap and the fallback used.) A stale publish after a release or a runtime restart must not resurrect a lane (generation/claim guard), and lanes are capped in number.

**A11. Lifecycle delivery.** Native buffers lifecycle events (cap 32) until the first JS `lifecycle` listener attaches (override `addListener`), drains them in order then, and never lets a live event overtake a buffered one. `getStatus` (A1) is the authoritative catch-up. `dataRequest` is emitted only if a JS listener exists; otherwise native answers null immediately.

**A12. Identity constants.** `setWrapperInfo` accepts `context` and `build` from JS; `type` and `version` are NATIVE constants and any JS value for them is ignored (the type string identifies this wrapper).

**A13. Known limitation, documented not mitigated here.** In debug builds Capacitor logs every plugin payload (`methodData`) at verbose level, so launch tokens, forwarded log lines and event JSON reach logcat/the console, and the SDK may capture those lines again. This undercuts the no-native-text-in-logs rule for apps that leave Capacitor logging on. It is recorded in `design.md`; the customer-facing docs must tell users to set `loggingBehavior` to `none`/`production`, and a later phase decides whether a check can warn.

## Amendments, third batch (2026-11-30, privacy review)

**A14. Attachments (later phase, decided now so nobody invents it).** Neither SDK caps attachments on the wrapper path, so the wrapper enforces both limits. Data attachments (base64/bytes) are size-checked in JS. PATH attachments are size-checked NATIVELY (native stats the file; over 3 MB => reject `bugsee.addAttachment.invalid`); JS cannot know a file's size. The 5-attachment count is enforced for attachments the wrapper adds, with a reserve/commit/release budget so concurrent adds cannot exceed it; it does not count attachments a native customer handler added.

**A15. Secure-region state model.** One registry and one tracker family per page (one JS runtime per process). Trackers share the registry; a tracker removes ONLY its own items on dispose; a whole surface is released only by an explicit `releaseSurface` (the surface itself is gone). Native lane state lives in a process-wide store (not in the plugin instance) and survives stop/launch and plugin re-creation; it is marked unknown (fail closed) on page reload/renderer loss (A10). A new JS runtime starts with an empty registry, so its first publish per surface always crosses. The registry exposes (a) an `invalidateAll()` that forces the next tick to re-publish every lane, and (b) a `confirmed(surface)` promise that resolves when the surface's current union was accepted by native, which JS uses to decide when to call `wrapperReady({})`.

**A16. Option values.** JS gates option keys AND checks each value's primitive type against the generated `type` (int/bool/float/string/enum-by-name); a wrong type is rejected locally with a code-only error. JSON number ambiguity for float keys is accepted. Label caps (1024 UTF-16 units per label, 100 labels) and the attribute-name cap (1024) are wrapper policy, listed here so native packages do not invent different ones.

**A17 (clarifications).** `stop({})` resolves when the SDK's completion fires, and rejects `bugsee.stop.failed` if no completion arrives within 10 s (supersedes "resolves `{}`"). In `channelNetworkEvent`, JS strips `null` values (null means absent) before validating; array-valued header values are invalid. The wire spelling of the network stage is the Android `NetworkEvent.NetworkEventStage` string set; iOS maps it to its own event type.

**A18. [SUPERSEDED by A21: the `claim` field no longer exists; kept for history only.] Optional `claim` on `publishSecureRectangles`.** JSON may carry `claim`: a non-negative integer that the JS registry increments per surface on every runtime start / re-claim. Native ignores a publish whose `claim` is lower than the highest it has seen for that surface (also after `releaseSecureSurface`), so a stale publish from an old runtime cannot resurrect a lane. Absent `claim` is accepted (backward compatible). The JS registry (privacy package) generates it from a per-page counter that starts from `Date.now()`-independent monotonic state kept in `sessionStorage`-free memory plus a native-provided epoch if available; phase 1: a per-registry integer that increments on `invalidateAll()` and on every registry creation.

**A19 (its claim-epoch, listener-purge and page-start rules are SUPERSEDED by A21/A25; the overflow lane, the density cross-check and the stage spelling below remain in force).**
- `claim` semantics: native keeps `highestClaim` per surface AND a per-surface EPOCH. `onPageStarted`, renderer loss and `releaseSecureSurface` start a new epoch for that surface: `highestClaim` is reset, so the first publish of the new page is accepted whatever its claim. Within an epoch a publish with a lower claim than the highest seen is REJECTED `bugsee.publishSecureRectangles.invalid` (not silently accepted), so JS `confirmed()` does not resolve for a stale publish. A `claim` that is present but not a non-negative integer is rejected `invalid`. Claim entries of released surfaces are evicted oldest-first.
- Overflow: when the lane cap is reached, a new surface is served as a fail-closed overflow lane (one display-bounds rectangle); it is never rejected into "nothing served".
- Density cross-check (Android): when `dpr` differs from the sampled display density by more than 5% [Android: tightened to 0.5% by A21; iOS keeps 5% against the screen scale], the surface fails closed (a JS bug or odd viewport must not under-mask).
- Origin/display samples are taken on the UI thread; `serve()` may post a throttled re-sample (bounded staleness of one pull) for window moves that trigger no layout (freeform/DeX). Display bounds are sampled with the origin, not read on the capture thread.
- `dataRequest` gating uses a native per-page generation: a listener counts only if it attached after the last page start (Capacitor 6 `bridge.reset()` does NOT clear plugin listeners).
- Wire stage spelling for `channelNetworkEvent.stage` (exact, case-sensitive; Android `NetworkEvent.NetworkEventStage.fromString`): `before`, `complete`, `redirect`, `error`, `abort`, `timing`, `websocket`. iOS maps these to its own event types.

**A20 (option values).** iOS takes enum-valued options as numbers and Android takes constant names. JS therefore resolves an enum option's NAME to the platform's own number for iOS (from the generated per-platform tables) and passes the name for Android; native forwards verbatim. JS range-checks `int` options to int32 and `float` options to the float32 range, and accepts `null` only for options whose default is null. A rejected `publishSecureRectangles` (any reason) must not resolve `confirmed()`. For `invalid`/`failed` the registry retries with capped exponential backoff; for `stale` it follows A21 (re-read the page token, `invalidateAll()`, republish), paced by the same capped backoff so a misbehaving native can never produce a loop.

---

## A21. Page token (SUPERSEDES the `claim` / epoch scheme of A18 and A19 and the listener purge of A19)

Reason: a claim counter has no page identity, so an old page's late publish could be accepted while the new page's were rejected (new page unmasked), and purging plugin listeners on page start could delete the new page's own listeners.

- Native keeps a **page generation** integer per process, starting at 1, incremented on every page start and renderer loss. `getStatus({})` now returns `{ status, page }`.
- `publishSecureRectangles` carries `page` (required; absent or non-integer => `bugsee.publishSecureRectangles.invalid`) and NO `claim` (the field is removed; native rejects it as an unknown field). Native accepts a publish only when `page` equals the current generation; otherwise it rejects `bugsee.publishSecureRectangles.stale`, changes nothing, and the surface stays (or becomes) UNKNOWN => fail closed. Page start and renderer loss still mark the `main` lanes unknown (A10); the next accepted publish clears it.
- `releaseSecureSurface` carries no epoch semantics: it removes a non-`main` lane and leaves `main` unknown (see the `releaseSecureSurface` method line; the optional `page` lets native ignore an old page's non-`main` release). A late publish from an OLD page is stale by its page token; a re-claim by the same page is legitimate.
- JS obligations: take `page` from `getStatus` at start and after every `stale` rejection; on `stale`, re-read `getStatus`, `invalidateAll()` and republish with the new token. `confirmed()` never resolves for a stale or otherwise rejected publish. JS sends the token it last read; it never invents one.
- No listener purge. Plugin listeners are left alone on page start (stale JS callbacks are ignored by the WebView; a `dataRequest` to a dead listener is answered null at the 450 ms deadline; lifecycle events lost in the gap are recovered by `getStatus`). `dataRequest` is gated only by `hasListeners`.
- Fail closed numerics: the Android dpr/density tolerance is 0.5% (dpr and density normally come from the same source); a legitimate density override that diverges fails the main surface closed and must be documented for customers. Display metrics are sampled with the origin on layout/configuration/DisplayListener events, not on every pre-draw.
- `bodyAbsenceReason` (A2) is one of: `no_data`, `size_too_large`, `unsupported_content_type`, `no_content_type`, `cant_read_data`; anything else is `invalid` (JS validates it too).

**A22. `pageChanged` event and page-start cleanup.** On every page generation bump (page start, renderer loss) native emits `pageChanged` `{ page: number }` to JS listeners (if any), in addition to marking `main` unknown. JS reacts by updating its token, calling `invalidateAll()` on the secure-region registry and republishing, so a page that was black-locked by a late page-start notification recovers without needing its rectangles to change. Native does NOT re-buffer lifecycle events on page start (the new page's gap is covered by `getStatus`). On page start / renderer loss native also drops every non-`main` lane and the overflow set: they belong to the dead page.

**A23. iOS specifics (iOS review).**
- **Coordinate space.** The SDK takes rectangles in SCREEN points (the SDK's SPI header). iOS converts the web view's rectangles to screen space through the screen's `fixedCoordinateSpace` (not window space; iPad Split View, Slide Over and Stage Manager offset the scene), clamps to the screen bounds, uses the full screen bounds for the fail-closed rectangle, and re-samples on the main thread when pulled (a window drag triggers no layout). The "origin in the window" wording of the first contract text is replaced by this.
- **Page start on iOS** = commit of the new document, not provisional navigation start (KVO on `isLoading` alone fires while the old page is still alive): bump the page generation and mark `main` unknown at commit (a workable signal: `url` change while loading, or the web view's navigation commit), and recover (do not leave the screen masked) when a provisional navigation fails or is cancelled and the old page stays (generation unchanged, unknown mark cleared only by a publish carrying the current token). A22 cleanup applies (drop non-`main` lanes and overflow on page start).
- **Display.** iOS serves display 0 only; the `display` field of every surface is ignored on iOS. Overflow is tracked per surface, never cleared by releasing an unrelated surface.
- **Network numbers.** `size`, `bodyByteSize`: non-negative integers; `responseCode`: integer 0 (none) or 100..599; JS validates the same ranges so native never rejects what JS accepts. `errorDescription` on the error stage is passed to the SDK's error slot; `bodyAbsenceReason` maps to the SDK's own symbols.
- **Open (device test needed):** visual-viewport offsets (keyboard) vs layout-viewport `getBoundingClientRect`; content insets other than `never` (iOS fails the lane closed unless the inset is folded into the origin; document for customers).
- Parity note: unknown/hidden launch option keys reject the whole launch on iOS and are dropped on Android. Accepted; JS gates first, so native never sees them in normal use.

**A24 (supersedes the "stays (or becomes) UNKNOWN" wording of A21 for non-main surfaces; iOS review round 2).**
- A STALE publish (wrong `page`) marks the `main` surface unknown (if it is not already) and nothing else: a stale publish for any non-`main` surface is rejected `stale`, stores nothing and never creates a lane (junk surface names must not exhaust the lane cap or black out the display). Both platforms.
- A page start also happens when the web view RESTORES a page from the back/forward cache (iOS: `pageshow` with `persisted == true`, posted by the same document-start script): bump the generation, mark `main` unknown, emit `pageChanged`. Android WebView does not use bfcache for the Capacitor WebView as far as could be determined statically (UNVERIFIED on device): the Android package must at least document that assumption.
- The page-generation check and the store write are one atomic step (the check happens under the store's lock) so a commit between them cannot store an old page's rectangles with the unknown mark cleared.


---

## Amendments, fourth batch (2026-11-30, PR review round 1)

**A14 addendum (path attachments).** The 3 MB limit must hold for the bytes that are actually attached, not for a file size read earlier: native copies the file into a private temporary file with a BOUNDED read (stops at 3 MB + 1 byte and rejects `bugsee.addAttachment.invalid` if the limit is exceeded), checks the copy, and attaches the copy (never the original path), so a file that grows between the check and the read cannot exceed the limit. Later phase (report proxy); recorded here so nobody implements a stat-then-attach.

**A25. The page generation bumps at document COMMIT, never at navigation start (refines A21; closes "old document re-reads the token").** A21 tells a publisher that received `stale` to re-read `getStatus` and republish. If the generation were bumped while the OLD document is still running, that document could obtain the new token and publish its rectangles for the NEW page. Therefore the bump happens only when the old document is gone: iOS at the commit of the new document (document-start user script, and `pageshow` with `persisted == true` for bfcache restores); Android at `WebViewClient.onPageCommitVisible` (API 23+; on API 22 the callback does not exist and the bump falls back to `onPageStarted`, a documented weaker mode) and at renderer loss. Navigation start changes nothing: the old document is still displayed and its rectangles are still correct. A navigation that never commits (cancelled, download, 204) changes nothing. At the bump native marks `main` unknown (A10), emits `pageChanged` (A22) and drops non-`main` lanes. Residual, documented and not closed here: a document that keeps executing after its replacement committed (a frozen bfcache page, `beforeunload` handlers) could still re-read the token; binding the token to a per-document nonce injected at document start is the long-term fix (needs `DOCUMENT_START_SCRIPT` on Android) and is a later-phase item.

**A26. A stale `main` publish notifies the current page.** When native rejects a `publishSecureRectangles` for `main` as `stale` it marks `main` unknown (A24) AND emits `pageChanged` `{ page: <current generation> }` (A22), so the current page re-reads the token and republishes without depending on the stale sender. A stale non-`main` publish stores nothing and emits nothing (A24). JS coalesces the resulting `handlePageChanged` calls, so a flapping stale sender can only cause paced republishing (a second JS runtime in one process is unsupported).

**A27. `launch` outcome (iOS review).** `launch` rejects `bugsee.launch.failed` only for a refusal the SDK makes synchronously (for example an empty token). A launch may complete after the promise resolves; a later failure cannot reject the promise and is observable only through the lifecycle events. JS must therefore treat the `lifecycle` events, not the `launch` promise, as the source of truth for whether the SDK is running.

## A28. `deleteCollectedDataOnDevice` (phase 2)
`deleteCollectedDataOnDevice({ includingIntermediate: boolean, includingBundles: boolean })` resolves `{}` when the SDK reports that everything asked for was deleted. Both flags must be real booleans: anything else (missing, `null`, a number or string) rejects `bugsee.deleteCollectedData.invalid` and the SDK is not called. The SDK must be stopped first: when it refuses (still running, a bundle being uploaded or assembled) or reports failure, native rejects `bugsee.deleteCollectedData.failed` and nothing is promised deleted. Crashes not yet reported are kept by the SDK. Android calls the public overload taking both flags and a completion; iOS calls the public method of the same shape. Native answers exactly once (a completion that fires twice is ignored); iOS also fails after the same safety deadline as `stop` if the completion never arrives. The JS facade defaults both flags to `false`.

## A29. Data calls (phase 2): user identity, attributes, events, traces
Ten methods. Reject codes are `bugsee.<method>.<invalid|failed>` with the method name as the operation. Native calls the SDK's public API on the thread the SDK documents (iOS: not main-bound for these; Android: from the plugin thread), never blocks on JS, and answers exactly once. Nothing from an SDK error or a user value is placed in a reject.

| Method | Input | Resolves | Native rules |
|---|---|---|---|
| `setUserIdentifier` | `{ identifier: string }` | `{}` | non-empty string, else `invalid` |
| `getUserIdentifier` | `{}` | `{ identifier: string \| null }` | `null` when none is set |
| `clearUserIdentifier` | `{}` | `{}` | |
| `setAttribute` | `{ name: string, json: string }` | `{}` | `name` non-empty. `json` is the JSON text of ONE scalar: a string, a finite number or a boolean; anything else (object, array, null, malformed text) is `invalid`. An integral number within the 64-bit integer range is passed as an integer, any other number as a double. iOS answers NO from the SDK -> `failed` |
| `getAttribute` | `{ name: string }` | `{ json: string \| null }` | `json` is the JSON text of the scalar, `null` when absent |
| `getAllAttributes` | `{}` | `{ json: string }` | JSON object text of the scalar attributes; `{}` text when none. A non-scalar SDK value is left out |
| `clearAttribute` | `{ name: string }` | `{}` | iOS answers NO -> `failed` |
| `clearAllAttributes` | `{}` | `{}` | iOS answers NO -> `failed` |
| `event` | `{ name: string, paramsJson: string \| null }` | `{}` | `name` non-empty. `paramsJson` is `null` (no parameters) or the JSON text of a flat object whose values are scalars as above; anything else is `invalid` |
| `trace` | `{ name: string, json: string }` | `{}` | `name` non-empty; `json` is one scalar as above |

Lone surrogates are replaced in JS before `JSON.stringify` (see `bridge-semantics.md`); native does not need to repair them. An SDK that is not launched may drop or refuse a call: a refusal that the SDK reports is `failed`; a silent drop resolves `{}`.

## A30. Error reporting (phase 2): `logException`, `logUnhandledException`, `testNativeCrash`
`logException({ json })` and `logUnhandledException({ json })` take the JSON text of `{ name: string, message: string, frames: [{ function: string, file: string, line: number, column: number }], domain?: string, skipFrames?: number }`. The JS layer builds it from any thrown value: `name` and `message` are capped (256 and 4096 characters), `frames` has at most 64 entries parsed from the engine's stack text, `domain` is omitted when empty and `skipFrames` when negative or not an integer. Native rejects `bugsee.<method>.invalid` for text that is not that object (a missing or non-string `name` or `message`, a non-array `frames`, a frame with a wrong-typed field) and `bugsee.<method>.failed` when the SDK throws. Both resolve `{}` once the SDK has accepted the call (the SDK files the report asynchronously).

- **Android.** The public SDK API takes a `Throwable`, so native builds a plain throwable whose type name is `name`, whose message is `message`, and whose stack is the parsed frames (declaring class: the file, method: the function, file name and line from the frame; unknown values as the platform's "unknown" markers). `domain` and `skipFrames` go to the overload that takes them. `logUnhandledException` calls the SDK's unhandled variant.
- **iOS.** The public API takes a name and a reason, plus options for the domain and the skipped frames. Native passes `name`, a reason made of `message` followed by up to the first ten frames as text (capped at 4096 characters), and the options. The SDK has no public way to attach foreign frames, so it records the native call stack; reports of JavaScript errors may therefore group by that stack. This is a known limitation, listed in `status.md`.
- `testNativeCrash({})` calls the SDK's public test crash. iOS: it does not return on success; it resolves `{}` only if the SDK returns. Android: the SDK's test crash throws synchronously, so native runs it as its own task on the main looper (outside any catch, where the throw reaches the uncaught handler) and resolves `{}` once the task is scheduled; `failed` only if it cannot be scheduled.
