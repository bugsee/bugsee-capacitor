# Capacitor bridge semantics: nested nulls, numbers, lone surrogates, call order

Experiment, not a product change. No Bugsee SDK, endpoint or token was used. A tiny local test plugin
("BridgeExp", Swift and Java, unrelated to Bugsee) logged exactly what native received and resolved
with the same description. The questions under test are listed below (null handling, number range, lone surrogates, call ordering).

All values below are MEASURED from the raw logs listed at the end unless explicitly marked INFERENCE.

## Environment and versions

| Item | Value |
|---|---|
| Capacitor | 6.2.4 (core, cli, ios, android all 6.2.4) and 8.6.3 (all four 8.6.3) |
| iOS | iPhone 16 Pro simulator, iOS 18.5 runtime, current Xcode, built for the simulator with a deployment target of 15.0 |
| Android | Android emulator, API 33 (Android 13), arm64, WebView/Chrome 109 (from the user-agent string) |
| Node | 18.20.6 for Capacitor 6, 22.20.0 for Capacitor 8 |
| Android build | Capacitor 6: Gradle 8.2.1, JDK 17; Capacitor 8: Gradle 8.14.3, JDK 21 (Zulu) |
| iOS integration | Capacitor 6: CocoaPods workspace; Capacitor 8: Swift Package Manager (capacitor-swift-pm 8.6.3) |

Results were identical between Capacitor 6.2.4 and 8.6.3 on each platform for every native-side line of
Q1, Q2 and Q3 (95 distinct PROBE/ECHO/PARSE lines per platform, `diff` of the sorted, normalised native
lines was empty), and for all five order experiments. Only the JSON key order of the resolved echo differs
(irrelevant). So every table below applies to both versions unless stated.

## How it was measured

- Plugin methods: `probe(options)` (describes the whole received options object and resolves with the
  description), `echo`, `parseJson(json)` (platform JSON parser, catches errors), `report(text)`,
  `voidSeq`/`voidSlow` (return type none), `retSeq`/`retSlow` (promise), `orderReset`, `orderDump`.
- Describing is by type and exact value: iOS `NSNumber` with `objCType`, `doubleValue` printed `%.17g`,
  `int64Value`, `uint64Value`; strings as `NSString` UTF-16 code units in hex (so a lone surrogate is not
  silently replaced by Swift `String`); Android class name plus `toString`, doubles as raw bits, strings as
  UTF-16 code units.
- The web page (`www/index.html`, plain JS) runs all probes on load, each in try/catch, and reports the
  JS-side outcome through `report(text)`. Resolved: 97 probes per run, rejected: 0, on both platforms and
  both Capacitor versions.
- Plugin registered in code: iOS `MainViewController.capacitorDidLoad` calls
  `bridge?.registerPluginInstance`; Android `registerPlugin(BridgeExpPlugin.class)` in `MainActivity.onCreate`.
  Capacitor 8 iOS template builds `CAPBridgeViewController()` directly in `SceneDelegate`, so in the scratch
  copy that line was changed to `MainViewController()` (first Cap 8 iOS run had no output because of this).
- Page uses `Capacitor.Plugins.BridgeExp` (in the native-injected runtime `Capacitor.registerPlugin` is not
  a function in Capacitor 6; the page falls back to `Capacitor.Plugins`).

## Q1. Nested nulls

JS sent `{label, v: {a:null, b:{c:null, d:[null,1]}, e:1}}` etc.

| Case | iOS (6.2.4 and 8.6.3) | Android (6.2.4 and 8.6.3) |
|---|---|---|
| nested `{a:null,b:{c:null,d:[null,1]},e:1}` | keys KEPT, values `NSNull`; array element `NSNull` | keys KEPT, values `JSONObject.NULL`; array element `JSONObject.NULL` |
| round trip via resolve of that object | nulls preserved back to JS: `{"b":{"c":null,"d":[null,1]},"e":1,"a":null}` | preserved: `{"a":null,"b":{"c":null,"d":[null,1]},"e":1}` |
| `v: null` (key present, top level of options) | key present, `NSNull` (`hasV=true`) | key present, `JSONObject.NULL` (`hasV=true`) |
| `v: undefined` | key ABSENT (`hasV=false`) | key ABSENT (`hasV=false`) |
| nested `{a:undefined,b:1,c:[undefined]}` | `a` absent, `b`=1, `c`=`[NSNull]` (undefined in array becomes NSNull) | `a` absent, `b`=1, `c`=`[JSONObject.NULL]` |
| `v:[null,null]` | `[NSNull, NSNull]` | `[JSONObject.NULL, JSONObject.NULL]` |
| whole argument `null`, `undefined`, or omitted | options = empty dictionary `[:]` | options = empty `JSONObject {}` |

Evidence:
```
iOS     PROBE label=Q1_nested ... Dict{key[v]=>Dict{key[a]=>NSNull; key[b]=>Dict{key[c]=>NSNull; key[d]=>Array[NSNull, NSNumber(...1)]}; key[e]=>NSNumber(...1)}}
Android PROBE label=Q1_nested ... JSONObject{key[v]=>JSONObject{key[a]=>JSONObject.NULL; key[b]=>JSONObject{key[c]=>JSONObject.NULL; key[d]=>JSONArray[JSONObject.NULL, java.lang.Integer(1)]}; key[e]=>java.lang.Integer(1)}}
iOS     PROBE label=Q1_toplevel_v_undefined hasV=false      Android: same, hasV=false
```
Note: iOS reads `call.options` after Capacitor's own coercion (`JSTypes.coerceDictionaryToJSObject`); that is
what the plugin sees, and it keeps `NSNull`. On Android the plugin sees `call.getData()` (a `JSObject`, an
`org.json.JSONObject`); `has("a")` semantics were not separately tested, `opt` returned `JSONObject.NULL`.

## Q2. Numbers

Plain argument `{v: x}` and nested `{v: {n: x, a: [x]}}` gave the SAME result for every value on each
platform (the nested rows are not repeated).

| JS value (JSON.stringify) | iOS native receives | Android native receives |
|---|---|---|
| `2**53` (9007199254740992) | NSNumber objC `d` (double), exactly 9007199254740992 | `java.lang.Long` 9007199254740992 |
| `2**53+1` (JS already makes it ...992) | same as above, 9007199254740992 | `Long` 9007199254740992 |
| literal `9007199254740993` (JS parses to ...992) | 9007199254740992 | `Long` 9007199254740992 |
| `Number.MAX_SAFE_INTEGER` | double 9007199254740991, exact | `Long` 9007199254740991 |
| `2**31`, `2**32` | double 2147483648 / 4294967296 | `Long` 2147483648 / 4294967296 |
| `1` | NSNumber objC `d` (still a double, not an integer type) | `Integer` 1 |
| `2**63` (JSON text `9223372036854776000`) | double 9.2233720368547758e18; `int64Value` saturates to 9223372036854775807, `uint64Value`=9223372036854775808 | `Double` bits 43e0000000000000 (= 2^63) |
| `-2**63` | double -9.2233720368547758e18; `int64Value` -9223372036854775808 | `Double` bits c3e0000000000000 (NOT a Long, although representable) |
| `1e19` | double 1e19; `int64Value` saturates 9223372036854775807 | `Double` 1.0E19 (bits 43e158e460913d00) |
| `1e308` | double 1e308 | `Double` bits 7fe1ccf385ebc8a0 |
| `0.1` | double 0.10000000000000001 | `Double` bits 3fb999999999999a |
| `5e-324` | double 4.94e-324 | `Double` 4.9E-324 (bits 1) |
| `-1.5` | double -1.5 | `Double` -1.5 |
| `-0` | double `-0` (sign preserved; `i64`=0) | `Integer` 0 (SIGN LOST) |
| `NaN` | double NaN preserved | `JSONObject.NULL` (key kept, value null) |
| `Infinity`, `-Infinity` | double inf / -inf preserved | `JSONObject.NULL` |
| `true` | `__NSCFBoolean` (objC `c`) | `Boolean` true |

Evidence:
```
iOS     PROBE label=Q2_plain_2**63 ... NSNumber(objC=d,desc=9.223372036854776e+18,dbl=9.2233720368547758e+18,i64=9223372036854775807,u64=9223372036854775808)
Android PROBE label=Q2_plain_2**63 ... java.lang.Double(toString=9.223372036854776E18,bits=43e0000000000000,...)
iOS     PROBE label=Q2_plain_NaN ... NSNumber(objC=d,desc=nan,dbl=nan,...)      Android: JSONObject.NULL
iOS     PROBE label=Q2_plain_-0  ... NSNumber(objC=d,desc=-0,dbl=-0,i64=0)      Android: java.lang.Integer(0)
```
Round trip through `echo` (resolve back to JS) was run for every finite value; native received the same
values as in the table. NaN/Infinity were NOT echoed back (resolving NaN could crash iOS JSON serialisation;
not tested).

Conclusions on exactness: every integer up to and including 2^53 survives exactly (as a double on iOS, as a
`Long` on Android). Above 2^53 only some integers are representable at all (for example 9007199254740994 is), and JS has
already rounded the rest before the bridge (2^53+1 and the literal ...993 are ...992). 2^63 and 1e19 arrive as doubles on both (they never become
integers natively); native code that does `Long`/`int64` conversion on iOS saturates (not wraps). Android
returns different Java types for the same JS number depending on magnitude and fraction (`Integer`, `Long`,
`Double`), so native code must read numbers via `Number`, not cast.

## Q3. Lone surrogates

Strings: `'a\uD800b'` (lone high), `'a\uDC00b'` (lone low), `'a\u{1F600}b'` (valid pair), plus
`'a\uDE00\uD83Db'` (reversed pair) and `'a\uD83D'` (trailing high). Native code units logged as hex.

(a) plain string argument, (b) as an object KEY, nested in object/array (same as (a)):

| JS string | iOS receives | Android receives | Call fails? |
|---|---|---|---|
| lone high `a\uD800b` value | NSString len 3, units `0061 D800 0062` (PASS THROUGH) | String len 3, `0061 D800 0062` | no, resolved |
| lone high as KEY | key units `0061 D800 0062` | key `0061 D800 0062` | no |
| lone low `a\uDC00b` value / key | `0061 DC00 0062` | `0061 DC00 0062` | no |
| reversed pair | `0061 DE00 D83D 0062` | same | no |
| trailing high | `0061 D83D` | `0061 D83D` | no |
| valid pair | `0061 D83D DE00 0062` | `0061 D83D DE00 0062` | no |

So neither bridge rejects, replaces (no U+FFFD) or errors on a lone surrogate in a plain string argument or
key. Measured on iOS only through `NSString` (I read the object as `NSString`); I did not test what
`call.getString` (Swift `String`) returns for a lone surrogate. INFERENCE (not measured): Swift `String` cannot
hold a lone surrogate, so converting the NSString to `String` would substitute U+FFFD; my plugin avoided that
conversion deliberately.

(c) JSON TEXT produced by `JSON.stringify` (ASCII text containing `\ud800`), parsed natively by the plugin:

| JSON text | iOS `NSJSONSerialization` (`.fragmentsAllowed`) | Android `org.json` (`JSONTokener.nextValue`) |
|---|---|---|
| `{"k":"a\ud800b"}` | ERROR, NSCocoaErrorDomain code 3840 | OK, value units `0061 D800 0062` |
| `{"a\ud800b":1}` (key) | ERROR 3840 | OK, key `0061 D800 0062` |
| `"a\ud800b"` (fragment) | ERROR 3840 | OK |
| lone low `\udc00` (value, key, fragment) | ERROR 3840 | OK, `DC00` kept |
| reversed pair `\ude00\ud83d` | ERROR 3840 | OK, units `DE00 D83D` kept |
| trailing high `a\ud83d"` | ERROR 3840 | OK |
| hand-written `{"k":"\ud800"}` / `{"k":"\udc00"}` | ERROR 3840 | OK, `D800` / `DC00` |
| valid pair: `JSON.stringify` emits the raw emoji (utf8 14 bytes) | OK, units `D83D DE00` | OK, `D83D DE00` |
| valid pair escaped `{"k":"😀"}` | OK, units `D83D DE00` | OK, `D83D DE00` |
| `{"k":"é"}` control | OK `00E9` | OK `00E9` |

Evidence:
```
iOS     PARSE label=Q3c_json_val_hi  inputUnitsLen=16 utf8Len=16 result=ERROR domain=NSCocoaErrorDomain code=3840
Android PARSE label=Q3c_json_val_hi  inputUnitsLen=16 result=OK JSONObject{key[k]=>String(len=3,units=[0061 D800 0062])}
iOS     PARSE label=Q3c_json_ascii_pair result=OK Dict{key[k]=>NSString(len=2,units=[D83D DE00])}
```
Whole-call failure: no. The bridge delivers the call and the plugin runs on both platforms (resolved, not
rejected). The failure on iOS is only inside the native JSON parse (the plugin saw an NSError); if native
code does not handle the error, the whole payload is lost on iOS and kept on Android. This confirms that iOS rejects `\ud800` JSON text and Android accepts it, measured on both Capacitor versions.
Not tested: JSON text containing the lone surrogate as raw UTF-8 bytes (`ED A0 80`) on iOS.

## Q4. Call order

Experiments (counts are from the plugin's own execution log):

- EXP1: 500 rounds of `voidSeq(i)` (return type none) then `await retSeq(i)` (promise).
- EXP2: 200 reps of A(none) B(promise) C(none) D(promise) issued back-to-back WITHOUT awaiting between, 800 calls.
- EXP3: 300 promise calls issued without awaiting.
- EXP4: 30 reps of 5 calls without awaiting: voidSlow(20 ms sleep, none), retSeq, retSlow(20 ms), voidSeq, retSeq.
- EXP5: voidSlow(20 ms) then `await retSeq`, x30.

| Experiment | iOS 6.2.4 | iOS 8.6.3 | Android 6.2.4 | Android 8.6.3 |
|---|---|---|---|---|
| EXP1 rounds, returning call ran before its earlier void call | 0 of 500 | 0 of 500 | 0 of 500 | 0 of 500 |
| EXP1 returning call saw a stale "last void" | 0 | 0 | 0 | 0 |
| EXP2 native exec order = issue order (800 calls) | identical, 0 descents | identical | identical | identical |
| EXP2/3/4 JS resolve order descents | 0 | 0 | 0 | 0 |
| EXP3 (300 promise calls, no await) exec order | identical | identical | identical | identical |
| EXP4 (150 calls incl. 20 ms sleepers) exec order | identical | identical | identical | identical |
| EXP5 exec order | identical | identical | identical | identical |
| Thread / queue of EVERY call (none and promise, 1290 R + 930 V + slow variants) | background, serial dispatch queue label `bridge` | same | background HandlerThread `CapacitorPlugins` (id 94; id 95 in Cap 8 run) | same |

Evidence:
```
iOS     SEQ kind=V n=0 ... thread=bg name= queue=bridge      SEQ kind=R n=1 ... queue=bridge
Android SEQ kind=V n=0 ... thread=bg name=CapacitorPlugins id=94   SEQ kind=R n=1 ... name=CapacitorPlugins id=94
EXP1 void;await ret rounds=500 execCount=1000 retSawStaleLastVoid=0 retBeforeEarlierVoid=0 execDescents=0
EXP2 ... execCount=800 execDescents=0 resolveDescents=0 execIsIdentity=true
```
(Per-call thread tally from the logs: `1290 R`, `930 V`, `30 RS`, `60 VS`, all on the same single thread per platform.)

Test artifact to disregard: EXP5 printed `retSawStaleLastVoid=30`. That is a bug in my plugin, not reordering:
`voidSlow` records kind `VS` and only kind `V` updates the "last void" counter. The valid EXP5 signal is
`execIsIdentity=true` (native executed in issue order).

In this plugin, a return type of none and a promise return type are executed on the same single serial
queue/thread per platform, in JS issue order, so a later returning call cannot overtake an earlier void call.
A 20 ms sleep in a void method delayed all later calls (they queue behind it), consistent with a single
serial executor. Void and promise methods did not run on different paths for
Capacitor plugin methods on either platform or version in these tests.

## Exception: error reports leave the serial order (Android)
The measurements above hold for plugin methods that run to completion on the plugin thread. Since contract A30, Android
`logException` and `logUnhandledException` do not: they release the plugin thread at once and run on their own lanes
(handled and unhandled each have one single-thread executor and a bounded queue), so a report on the unhandled lane is never queued behind
handled reports (since A55 that lane serves only the global capture after `setGlobalErrorsAsCrash(true)`; the public `logUnhandledException` shares the handled lane), and a slow report never holds later plugin calls (a plugin call issued before the fatal one that is itself slow
still runs first). What this means for ordering:
- Within each lane, calls run in issue order (a handled report never overtakes an earlier handled report; likewise unhandled).
- Between the lanes, and against every other plugin call, there is no order. A call made after `logException` (for example
  `setAttribute`) can run before the report is filed. An unhandled report is handed to its lane in issue order, after every
  earlier plugin call has run on the plugin thread.
- Each call still answers once, after the SDK call returns (or `stale` without one, when a stop ended its run, `failed` at once when its queue is full, or `invalid` at once, on the plugin thread, for a payload of the wrong shape). Answers of these calls
  may arrive after answers of later calls. iOS is unchanged: both calls run on the serial `bridge` queue.
- Since contract A55 the public `logUnhandledException` goes through the bridge's `logException`, so it uses the handled lane too; the unhandled lane serves only the global capture after `setGlobalErrorsAsCrash(true)`.
- Since contract A51 the global error capture (window errors, unhandled rejections) files through `logException` by default, so on Android it uses the handled lane (bounded queue, answers `stale` after a stop) and, with `setGlobalErrorsAsCrash(true)`, the unhandled lane as before. It is limited to 10 reports per 60 s, which bounds what it submits per window, not what is outstanding: while the SDK call at the head of a lane is slow, allowed reports of later windows can queue behind it, so with the default (error reports) the capture can take slots of the handled lane that the customer's own `logException` calls also use, and one of those calls can then answer `bugsee.logException.failed` (queue full) until the lane drains. The unhandled lane is not shared with it unless the crash opt-in is on. Since A55 the customer's own `logUnhandledException` calls also use the handled lane, so a backlog there (the capture, handled and unhandled customer calls together) can make any of them answer `failed` (queue full) until it drains; before A55 `logUnhandledException` had a lane of its own.
- A `stop` through the wrapper (whether or not it succeeds) ends the run the queued reports belong to: reports accepted before it that have not started
  reject `stale` and are not filed (one already inside the SDK call finishes). Reports accepted after the stop call belong to the next run, but one sent before the stop has answered reaches an SDK that is still stopping: await `stop()` first.
- The lanes are process-wide. Destroying the plugin stops that instance sending to them: later calls reject `failed`, accepted reports
  are still filed and answered, in order, ahead of a recreated plugin's reports. An SDK call that throws is answered `failed`; an answer that fails to be delivered is retried once as `failed`, then given up.
This path is covered by the JVM harness only (fake SDK, real lane executors), not by a device run.

## iOS: which thread each SDK call runs on

Capacitor runs every plugin call on its serial `bridge` queue (see Q4). The plugin makes an SDK call there, as it is, unless the call
is in the first row below (hopped to the main thread first) or in one of the last three rows. The hop is asynchronous (`DispatchQueue.main.async`, or
inline when already on main): a synchronous hop from the bridge queue could deadlock if main ever waited on that queue.

Basis for the split (public facts only). The SDK's published headers say little about threads: the completion of `deleteCollectedData` and
of `uploadReport` is delivered on main, a created report's own completion is not, a video export completes on main, and the active span of
`startTransaction` is kept per thread. They state no main-thread requirement for the data calls. The plugin hops the calls listed in the first row below (those that start or
stop the SDK, show or change what is on screen (the report dialog's colors included), upload a bug report, open the report dialog or send a notification, delete collected data, ask for a new created report or hand one back to
the SDK, or keep per-thread state). That is a description of the current set, not a rule taken from a public requirement. It does not hop the data,
launch-option, event, trace and error calls, nor the reads and edits of a held created report: the React Native wrapper runs those on main as
well (it runs nearly every SDK entry point on main, log lines excepted; Flutter's platform channel is already on main), but no public
document says they need it, so the plugin leaves them where they arrive. No call is known to require main beyond the first row, and none is known
to be safe on any thread either. Tests pin the calls that go through the plugin's SDK seam, for the paths they drive (see below); the wrapper-channel calls are not pinned by a test.

| Thread | SDK calls |
|---|---|
| Main (hopped, async) | `launch`, `stop`, `deleteCollectedData`, `startBlackout`, `endBlackout`, `isBlackout`, `captureViewHierarchy`, `setReportColor`, `reportColor` (the report colors of `setAppearance` and `getAppearance`: the theme's properties are plain, non-atomic ones), `upload`, `showReportDialog`, `notify`, `createReport`, `uploadReport`, `startTransaction` and every call on a held span (child, name, description, attribute, status, finish, and the reads of its ids, sampled flag and finished state) |
| Bridge queue (no hop) | `setUserIdentifier`, `getUserIdentifier`, `clearUserIdentifier`, `setAttribute`, `getAttribute`, `clearAttribute`, `clearAllAttributes`, `getAllAttributes`, `getLaunchOptions`, `getHostLaunchOptions`, `getBuildTokenFingerprint` (reads the app's own file or plist, no SDK call), `event`, `trace`, `logException`, `logUnhandledException`, `testNativeCrash`, every call on a held created report except upload and the attachment drop in the next row (reads, summary, description, severity, labels, video, attributes, adding an attachment), the wrapper-channel calls (`channelLog`, `channelNetworkEvent`, `channelBreadcrumb`, `channelNow`), and the SDK's exchange factory that `channelBreadcrumb` builds its crumb with |
| Utility queue | dropping the attachments of a created report that is discarded, expired or released, or that the SDK delivers after its create timed out, was released, or a different report delivered by a second answer (under the same lock the report operations take) |
| Whoever answers (the SDK's data-request result callback) | `dataReply` answers the SDK's pending request on the bridge queue; a request nobody can answer is answered nil at once on the thread the SDK asked from; the 450 ms deadline answers nil from the plugin's own `datarequest.deadline` queue. Each request is answered once. Report-handler completions are called inline on the thread the SDK called the handler on |
| Calling thread, under the plugin's registration lock | `setWrapper`: the early registration runs on the thread Capacitor calls the plugin's `load()` on, a changed identity (`setWrapperInfo`) on the bridge queue; registrations never overlap |

`next/packages/plugin/ios/harness/Tests/BugseePluginTests/ThreadingTests.swift` drives the bridge operations that reach the SDK through the plugin's SDK seam (the
driver, a created report and a span) from a stand-in bridge queue against a probe, and fails when one of those calls arrives on a different
thread from this table. It does not see the wrapper-channel calls (they go through the SDK's channel object, and the code never hops them) or the
exchange factory behind `channelBreadcrumb` (a separate seam the harness replaces),
the registration calls, or the operations that make no SDK call. A new seam method must be added to the probe to compile, but the test
only notices it if some operation it drives calls it. The attachment drop is driven through a discard only; expiry and release of a created report, and the
cancel of spans on a page reload, reach the SDK through the same code but are not driven.

A hopped call can also make direct SDK calls of its own, on main: `upload` and `showReportDialog` read the SDK's launch options to find the default
severity when it builds a call with a severity the app did not give (labels named, or, for `upload`, a report sent without its video).

Ordering consequence. Because only the first row hops, a hopped call and a direct call that JS issued one after the other can
reach the SDK in the other order: the direct call runs at once on the bridge queue, the hopped one when main gets to it. For example, a
`Bugsee.upload()` that is not awaited, followed by `Bugsee.setAttribute()`, can reach the SDK as `setAttribute` first. Whether an app can
see this depends on the JS facade, which holds some calls back in its own queues (blackout calls behind a running `stop`, the calls on one created
report or one span behind each other, a new `createReport` behind a closing report, logs, network events and breadcrumbs while the SDK is not in a state that accepts them) and
orders `launch`, `stop` and `relaunch` among themselves, but does not hold the app's data, event, trace and attribute calls behind a hopped call.
An app that awaits each hopped call before the call that depends on
it is not affected. How the SDK treats an app data call that arrives before its launch is not covered here. Hopped calls from JS keep their order
among themselves (main is serial), which is what the blackout-before-launch rule relies on. The "native order = issue order" measurements above
hold for the calls that do not hop.

Main Thread Checker. A host-less test process does not load it by default (checked: no `libMainThreadChecker` image). The iOS job loads it
with `TEST_RUNNER_DYLD_INSERT_LIBRARIES="$(xcode-select -p)/usr/lib/libMainThreadChecker.dylib"` and sets `TEST_RUNNER_MTC_CRASH_ON_REPORT=1`, so
a UIKit call off main ends the test process, and `TEST_RUNNER_BUGSEE_REQUIRE_MTC=1`, so a run without the checker fails (without it the check skips). A
throwaway test that called UIKit from a background queue crashed under this setup, so it does detect. `MainThreadCheckerTests` then makes the
plugin's direct data, launch-option, event, trace, `logException` and `logUnhandledException` calls, and the exchange factory `channelBreadcrumb` uses, into the real SDK from a background queue (`testNativeCrash` ends the process and is not run), and the hopped blackout and
view-hierarchy calls on main. The created-report calls and the wrapper channel need a launched SDK, so they are not under the checker. The real SDK is
never launched in the harness, so a clean run covers the plugin's own code for the operations `ThreadingTests` drives off main (against a probe, not the real SDK) and the direct entry points above (against the real SDK), before a launch, and nothing the SDK
does on its own threads after one.

Not verified: a launched SDK on a device or simulator (Main Thread Checker output, or the absence of data races, in the direct calls above
while the SDK records), the real SDK's thread-safety under concurrent calls from the bridge queue and from main, and the thread a `lifecycle` or
data-request callback arrives on. Android calls the SDK on the plugin thread for most calls; that is tracked on its own (#108, #120).

## What was NOT tested or could not be run

- Physical devices (only a simulator and an emulator were used).
- Other iOS runtimes/OS versions, other Android API levels or WebView versions; a different WebView
  implementation (e.g. a vendor WebView, or the iOS 26/27 runtimes); Capacitor versions between 6.2.4 and 8.6.3.
- Plugin methods that themselves hop threads (`DispatchQueue.main.async`, `runOnUiThread`, `@objc` with
  `CAPPluginMethod` declared via the ObjC `CAP_PLUGIN` macro, Android `@PluginMethod` with other threading
  options). Only one plugin shape was tested (Swift `CAPBridgedPlugin`, Java `@CapacitorPlugin`).
- Main-thread contention, app backgrounding, webview reload, `keepAlive` callbacks, events/listeners,
  `retainedCall`, calls made from native into JS, Capacitor HTTP/CORS paths.
- Ordering between calls from two different JS contexts (iframes/workers).
- `call.getString` / `JSTypes` helper behaviour on lone surrogates (only raw `NSString` / JSONObject values
  were inspected); native-to-JS direction (a lone surrogate or NaN in a resolve result).
- Whether Android `JSObject.has` vs `isNull` behaves differently for null members (only `opt` was logged).
- iOS device build/signing (simulator only, `CODE_SIGNING_ALLOWED=NO`); release builds (debug builds only).
- Capacitor 7.x.
- The Android startup hold's give-up (contract A15 addendum): that `onRenderProcessGone`, a page commit and `handleOnDestroy` arrive while the hold is in force and in what order against the SDK's own start, and what the SDK's capture shows after the release with `main` unknown. Built and unit-tested on a JVM; not run on an emulator or device.
- Large payload sizes; the logcat/os_log line length limits were not an issue here but no payload over ~4 KB was sent.

## Measured vs inferred

Measured: every table above. Inferred (marked INFERENCE): the Swift `String` substitution note. Everything
else in the conclusions below restates the tables.

## Method (summary)
A tiny local test plugin (Swift and Java, unrelated to Bugsee) logged exactly what native received and resolved with the same description; a plain HTML page ran every probe on load. Native logs were read from the simulator's unified log and from logcat. Each result is the same on Capacitor 6.2.4 and 8.6.3 unless stated.

## Conclusions in plain language

- Does either bridge drop nested nulls? No. iOS gives `NSNull` and Android gives `JSONObject.NULL`, at every
  depth and in arrays, on Capacitor 6.2.4 and 8.6.3. Only `undefined` object members vanish (key absent)
  on both; `undefined` inside an array becomes null. So the null trap known from React Native's iOS bridge does not
  apply to Capacitor on either platform, and `null` as "clear" survives. Sending JSON text is not needed for null.
- Which numbers survive exactly? Integers up to 2^53 exactly, on both. Beyond 2^53 only the integers JS can
  represent survive (2^53+1 does not): JS rounds before the bridge. 2^63, -2^63, 1e19 arrive as doubles on both (Android as `Double`, not `Long`). Platform
  differences: iOS keeps `-0`, `NaN` and `Infinity`; Android turns `-0` into `Integer 0` and NaN/Infinity into
  null (the key stays). iOS everything is an `NSNumber` double; Android varies between `Integer`, `Long`, `Double`.
- Lone surrogates: a lone surrogate in a plain string, key or nested value is NOT rejected and NOT replaced on
  either platform; the bare code unit reaches native (iOS NSString, Android String). A `\ud800` in JSON text
  is rejected by `NSJSONSerialization` (error 3840, for lone high, lone low, reversed pair, trailing high) and
  accepted by `org.json` (the lone code unit is preserved). Valid pairs are fine on both. The call itself does
  not fail on either platform; the parse fails on iOS only. The rule to replace lone surrogates with
  U+FFFD before JSON encoding is confirmed as necessary for iOS.
- Order: preserved. 0 of 500 rounds reordered on iOS and on Android (both Capacitor versions), 0 descents in
  800 mixed none/promise calls without await, in 300 promise calls without await, and in a slow-call mix.
  All plugin calls, none and promise alike, run on one serial queue (iOS `bridge`) or one thread (Android
  `CapacitorPlugins`), so no returning call overtook a void call. Caveat: this holds for plugin methods that do
  their work inline; a method that hops threads itself would be outside what was measured.

## Summary (15 lines)

1. Nested nulls are KEPT on iOS (NSNull) and Android (JSONObject.NULL), objects and arrays, Cap 6.2.4 and 8.6.3.
2. `undefined` object members are dropped on both (key absent); `undefined` in arrays becomes null; null/undefined/omitted argument gives empty options on both.
3. Integers up to 2^53 are exact on both; 2^53+1 and literal ...993 become ...992 in JS before the bridge.
4. 2^63, -2^63, 1e19 arrive as doubles on both; iOS int64 conversion saturates; Android never gives a Long for them.
5. iOS preserves -0, NaN, Infinity (all NSNumber doubles); Android loses -0 (Integer 0) and turns NaN/Infinity into null.
6. Lone surrogates in plain strings, keys and nested values pass through unchanged on both; no rejection, no U+FFFD.
7. `\ud800` JSON text: NSJSONSerialization fails (NSCocoaErrorDomain 3840), org.json accepts and keeps the lone unit; valid pairs OK on both.
8. The call as a whole does not fail on either platform for a lone surrogate; only the native iOS JSON parse does.
9. Order: 0 of 500 void-then-await-returning rounds reordered on iOS and Android, both Capacitor versions.
10. 800 mixed none/promise calls without await, 300 promise calls without await, slow-call mix: native order = issue order, resolve order too.
11. iOS runs every plugin call on one serial queue ("bridge"); Android on one HandlerThread ("CapacitorPlugins"); none and promise alike.
12. So a returning call never overtook an earlier void call for Capacitor plugin methods in these tests.
13. Results identical for Capacitor 6.2.4 and 8.6.3 (native-side diff empty for Q1-Q3).
14. Not tested: physical devices, other OS/WebView versions, methods that hop threads, native-to-JS direction, NaN echo, getString on lone surrogates.
15. Test artifact: EXP5 "stale lastVoid=30" is a plugin bookkeeping bug (VS not counted), not reordering; execIsIdentity=true is the real result.
