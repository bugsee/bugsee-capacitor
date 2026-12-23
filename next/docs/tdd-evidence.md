# Retroactive TDD evidence

Status: evidence pass over the existing tests. This is not proof that the tests were written first.

For each production unit, deliberate behaviour mutations were applied one at a time (invert a condition, delete a guard or early return,
return a constant, skip a fail-closed branch, drop a validated field). The suite was run and the failing tests were recorded (red). The file
was then restored with `git checkout -- <file>` and the working tree checked clean. A mutation that no test caught (a "survivor") got a
new test first: it fails against the mutation and passes against the real code. No production code was changed.

## Scope and totals

| Language | Units | Mutations applied | Killed by the existing suite | Survived the existing suite | of which fixed by a new test | of which equivalent / not observable |
|---|---|---|---|---|---|---|
| TypeScript (`packages/plugin/src/core/**`, `src/privacy/**` without generated tables, `src/runtime.ts`, `tools/privacy/raw-messages.mjs`) | 17 | 116 | 98 | 18 | 15 | 3 |
| Java (`android/src/main/java/com/bugsee/capacitor/*`) | 25 (2 pure interfaces: no behaviour) | 126 valid (1 more hung the run and was re-done with a safer mutation) | 92 | 34 | 20 | 14 |
| Swift (`ios/Sources/BugseePlugin/*`) | 10 | 117 | 100 | 17 | 9 | 8 |

Totals: 359 valid mutations; 290 caught by the existing tests; 69 survived; 44 of those survivors got a new test; 25 are
equivalent or not observable in the harness (listed with the reason in the tables).

"Green" in the tables: after every mutation the file was restored and `git status` was checked clean (the runner asserts it). The suites were
re-run in full at the baseline and again at the end, after everything was restored (see below). A green re-run after every single mutation was
not performed.

Full suites after restore (end of the pass):

| Suite | Before (base commit) | After (with the added tests) |
|---|---|---|
| TypeScript (`npx vitest run` in `next/`) | 1153 passed | 1167 passed (20 files) |
| Android (`./gradlew test`) | 165 passed | 184 passed, 0 skipped |
| iOS (`xcodebuild test`, simulator) | 151 passed | 160 passed |

Commands used: `npx vitest run <paths>`; `./gradlew test --offline` from `next/packages/plugin/android/harness`;
`xcodebuild test -scheme BugseeHarness-Package -destination <simulator> CODE_SIGNING_ALLOWED=NO` from `next/packages/plugin/ios/harness`.
Failing test names are trimmed (timings and file prefixes removed, at most two per mutation, long names truncated).
`core/bridge.ts`, `UiThread`, `EventEmitter` hold types or interfaces; only the constants and registration name in `core/bridge.ts` were mutated.

## Mutation tables

### TypeScript

| Unit | Mutation | Red (failing tests) | Green | Note |
|---|---|---|---|---|
| `core/filters` | drop result when filter cleared mid-flight removed | filters: fail closed > clearing the filter while an event is in flight drops that event; filters: fail closed > clear then reinstall of the SAME function mid-flight still drops | restored, suite green |  |
| `core/filters` | kept-event shape validation removed | filters: fail closed > drops on keep with wrong-shaped event; filters: fail closed > drops on keep with null event | restored, suite green |  |
| `core/filters` | overload guard disabled | filters: fail closed > bounds in-flight decisions and drops the overflow | restored, suite green |  |
| `core/filters` | filter receives the live event instead of a deep copy | filters: pass-through and decisions > hands the filter a copy: mutating it does not change what we hold | restored, suite green |  |
| `core/filters` | explicit drop decision ignored | filters: pass-through and decisions > keep returns the (possibly modified) event; drop drops | restored, suite green |  |
| `core/filters` | no deadline timer | filters: fail closed > a hanging filter is dropped at the deadline (default 9 s) and a late answer is ignored; filters: fail closed > deadline is configurable and the timer is cleared when the filter answers | restored, suite green |  |
| `core/identity` | context keeps non-string values | identity > drops non-string context values instead of stringifying them | restored, suite green |  |
| `core/identity` | blank facts accepted | identity > turns missing, empty, blank and non-string facts into "unknown" | restored, suite green |  |
| `core/identity` | refine calls no longer serialized | identity > keeps two refinements in call order even if the first is slow; identity > refineIdentity (one-shot) really chains calls for the same bridge | restored, suite green |  |
| `core/identity` | context prototype-less object -> plain object | identity: context is a prototype-less record > a "__proto__" key from JSON survives as plain data and the reco | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `core/data-requests` | duplicate in-flight id answered twice | data requests > a duplicate of an in-flight id is answered once; the id is reusable after the answer | restored, suite green |  |
| `core/data-requests` | pending cap removed | data requests > bounds in-flight requests: the overflow is answered "no payload" without calling the handler | restored, suite green |  |
| `core/data-requests` | unsafe payload no longer withheld | data requests > a payload that cannot be made safe (cleanText throws) is answered hasPayload=false, never raw; data requests > a Safety that yields non-string JSON also fails closed | restored, suite green |  |
| `core/data-requests` | answer-once guard removed | data requests > answers hasPayload=false at 400 ms when the handler hangs, exactly once, and ignores the late  | restored, suite green |  |
| `core/data-requests` | no handler deadline | data requests > answers hasPayload=false at 400 ms when the handler hangs, exactly once, and ignores the late  | restored, suite green |  |
| `core/lifecycle` | stop() keeps status and page token | pageChanged (A22) > refreshPage: an answer that races a stop() does not resurrect the token; stop() resets derived state > status and page token are cleared by stop() | restored, suite green |  |
| `core/lifecycle` | stale refreshPage overwrites newer pageChanged token | pageChanged (A22) > refreshPage: a pageChanged event delivered while getStatus is in flight is NOT overwritten; pageChanged (A22) > refreshPage: an answer that races a stop() does not resurrect the token | restored, suite green |  |
| `core/lifecycle` | stale getStatus seed overrides newer event | status seed from getStatus (contract A1) > race: a status EVENT that arrives before the seed answer wins over ; status seed from getStatus (contract A1) > a seed from a stale run (stop during getStatus) is not applied | restored, suite green |  |
| `core/lifecycle` | non-integer page accepted | status seed from getStatus (contract A1) > refreshPage never throws: rejection, sync throw and malformed answe; pageChanged (A22) > ignores malformed payloads: no update, no notification, no throw | restored, suite green |  |
| `core/lifecycle` | prototype keys map to status | lifecycle > derives status only for the four transitions | restored, suite green |  |
| `core/channel` | network opens during launching | network events > are held through Launching and submitted when Launched; network events > while Launching, logs flow but the network queue stays held; Launched flushes the network que | restored, suite green |  |
| `core/channel` | breadcrumb timestamp in the future accepted | breadcrumbs: timestamp (A3) > pure rule: later than now; breadcrumbs: timestamp (A3) > through the channel (direct): later than now | restored, suite green |  |
| `core/channel` | stripNulls keeps nulls | network events: A2 schema is enforced locally before anything crosses > bodyAbsenceReason: the five contract s; network events: A2 schema is enforced locally before anything crosses > null in an optional field means ABSENT | restored, suite green |  |
| `core/channel` | overflow evicts newest instead of oldest | queue bounds > drops the OLDEST beyond the cap, counts it, never throws; status closes mid-flush: nothing is lost, nothing is sent twice > drop-oldest accounting stays intact when the | restored, suite green |  |
| `core/channel` | log source always Custom | logs: source, tag, validation, clock failures > missing or invalid source resolves to Custom; the five allowed; filters through the channel (fail closed, nothing original passes) > the filter can modify the message, tag an | restored, suite green |  |
| `core/channel` | response code range unchecked | network events: A2 schema is enforced locally before anything crosses > numeric ranges (A23): size/bodyByteSiz; network events: A2 schema is enforced locally before anything crosses > a filter returning an out-of-range num | restored, suite green |  |
| `core/channel` | no disposed check after filter | no-throw guarantees > an in-flight line finishing after dispose is not submitted | restored, suite green |  |
| `core/channel` | flush chunk bound removed | WrapperChannel: held output is flushed in bounded chunks > at most FLUSH_CHUNK (64) filter decisions are in fl | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `core/channel` | clock value unchecked | logs: source, tag, validation, clock failures > an unreadable SDK clock (returns NaN) stamps -1, never Date.no; logs: source, tag, validation, clock failures > an unreadable SDK clock (returns Infinity) stamps -1, never Da | restored, suite green |  |
| `core/channel` | clock read has no timeout | logs: source, tag, validation, clock failures > a clock read that never answers yields -1 after the clock time | restored, suite green |  |
| `core/channel` | network stage not required | network events: A2 schema is enforced locally before anything crosses > rejects missing stage with a code-only; network events: A2 schema is enforced locally before anything crosses > rejects empty stage with a code-only d | restored, suite green |  |
| `core/channel` | unknown network fields accepted | network events > are held again during Stopping and Stopped; network events: A2 schema is enforced locally before anything crosses > rejects unknown field with a code-only | restored, suite green |  |
| `runtime` | start after stop allowed | createRuntime lifecycle (review: stop/start symmetry) > a runtime is single-use: start() after stop() rejects ; createRuntime lifecycle (review: stop/start symmetry) > a failed start() followed by stop() stays terminal: no | restored, suite green |  |
| `runtime` | stop during identity refine not detected | createRuntime: seams the integration suite did not pin > stop() while the identity refine is pending: start()  | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `runtime` | stop does not dispose channel | createRuntime: seams the integration suite did not pin > stop() disposes the channel: a later log is dropped-d | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `runtime` | startup hold not declared | createRuntime: seams the integration suite did not pin > releaseStartupHold() declares the main surface itself | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `runtime` | wrapperReady never sent | createRuntime wiring > releaseStartupHold() calls wrapperReady only after the main set was accepted | restored, suite green |  |
| `runtime` | failed start cannot be retried | createRuntime lifecycle (review: stop/start symmetry) > a start() that rejected can be retried: nothing from t | restored, suite green |  |
| `runtime` | sink not wired to registry | createRuntime: seams the integration suite did not pin > the diagnostic sink is wired to the registry: a faile | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `privacy/safety` | cycle detection removed | toJsonText: cycle detection is by identity, not only by depth > a self-referencing object is refused after ONE | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `privacy/safety` | key collision after surrogate repair allowed | toJsonText: surrogates > two keys that collide after repair are refused (silent merge would lose data), code o | restored, suite green |  |
| `privacy/safety` | bigint silently dropped | toJsonText: failure is code-only > a BigInt that no toJSON converts; toJsonText: failure is code-only > a boxed BigInt is refused like JSON.stringify refuses it | restored, suite green |  |
| `privacy/safety` | toJSON ignored | toJsonText: equivalence with JSON.stringify on clean input > case 16; toJsonText: equivalence with JSON.stringify on clean input > case 17 | restored, suite green |  |
| `privacy/safety` | foreign error text leaks through toJsonText | toJsonText: failure is code-only > a throwing getter: the getter error text never survives; toJsonText: failure is code-only > a throwing toJSON | restored, suite green |  |
| `privacy/safety` | operation name not validated | rejectCode > rejects anything that is not a plain operation name or a known reason, without echoing it | restored, suite green |  |
| `privacy/safety` | printableIdentifier may cut a surrogate pair | helpers > printableIdentifier sanitises and caps without cutting a pair | restored, suite green |  |
| `privacy/safety` | createOnce emits repeatedly | helpers > createOnce logs a key once and swallows a throwing sink; tracker: fail closed > keeps the LAST published rectangle when measure throws, logs once with the class only | restored, suite green |  |
| `privacy/safety` | isPlainObject accepts class instances | helpers > isPlainObject | restored, suite green |  |
| `privacy/options-registry` | internal keys pass the gate | registry API (b) > internal keys are NEVER accepted from customer input, on either platform (a generic `$$` ru; A16: option VALUE types (validateOptionValues) > unknown and internal keys are still just dropped (not type er | restored, suite green |  |
| `privacy/options-registry` | iOS enum names not converted to numbers | A20: enum NAME -> iOS number (toNativeOptions) > iOS: every enum option, every name, resolves to the number in; A20: enum NAME -> iOS number (toNativeOptions) > known values from the SDK headers: iOS Blocker is 5 and Low i | restored, suite green |  |
| `privacy/options-registry` | iOS accepts case-insensitive enum names | A16: option VALUE types (validateOptionValues) > enum acceptance is the wrapper rule: Android takes the name ( | restored, suite green |  |
| `privacy/options-registry` | option values not type-validated | A16: option VALUE types (validateOptionValues) > rejects boolean given a string; A16: option VALUE types (validateOptionValues) > rejects boolean given a number | restored, suite green |  |
| `privacy/options-registry` | int32 range unchecked | A16: option VALUE types (validateOptionValues) > rejects int beyond the safe range; A16: option VALUE types (validateOptionValues) > rejects int just above int32 | restored, suite green |  |
| `privacy/options-registry` | null accepted for any option | A16: option VALUE types (validateOptionValues) > rejects null for a boolean (its default is not null); A16: option VALUE types (validateOptionValues) > rejects null for an int whose default is not null | restored, suite green |  |
| `privacy/options-registry` | throwing Proxy swallowed instead of rejected | hostile getters (code-only) > gate: a throwing getter or Proxy yields a code-only error whose text never escap | restored, suite green |  |
| `privacy/options-registry` | dropped-key list unbounded | registry API (b) > droppedKeys are sanitised, capped and name keys only | restored, suite green |  |
| `privacy/report-values` | int64 magnitude bound removed | attribute numbers > rejects \|v\| >= 2^63 (9223372036854776000); attribute numbers > rejects \|v\| >= 2^63 (-9223372036854776000) | restored, suite green |  |
| `privacy/report-values` | attribute collision after sanitising allowed | attribute names and records > two names that collide after sanitising are refused | restored, suite green |  |
| `privacy/report-values` | base64 canonical check removed | attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > rejects non-canonical base64 | restored, suite green |  |
| `privacy/report-values` | attachment count cap removed | attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > count includes RESERVED slots: five concur; attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > release gives the slot back; commit keeps  | restored, suite green |  |
| `privacy/report-values` | NUL in path accepted | attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > a NUL byte is refused in EVERY accepted pa | restored, suite green |  |
| `privacy/report-values` | remote file URL host accepted | attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > paths: absolute and file:// accepted (deco | restored, suite green |  |
| `privacy/report-values` | same attachment may hold two slots | attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > the SAME frozen descriptor cannot be reser | restored, suite green |  |
| `privacy/report-values` | commit of stale/unknown ticket counts | attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > release gives the slot back; commit keeps ; attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14) > the SAME frozen descriptor cannot be reser | restored, suite green |  |
| `privacy/report-values` | iOS severity 0 not unset | severity > iOS 0 is "unset" (safety net for out-of-range option / report not built through initializeReport) | restored, suite green |  |
| `privacy/report-values` | android float widening unrecognised | read-back comparison > Android float widening: 0.1 reads back as 0.10000000149011612 and matches with widened ; read-back comparison > Android widening is only the float32 rounding, nothing looser | restored, suite green |  |
| `privacy/report-values` | label count cap removed | labels > enforces the wrapper-chosen length and count caps | restored, suite green |  |
| `privacy/report-values` | attribute band always safe | attribute strings and other types > the ~800 ASCII safe boundary: documented bands | restored, suite green |  |
| `privacy/report-values` | empty user id sets instead of clears | user identifier > null, undefined and the empty string all mean clear, identically | restored, suite green |  |
| `privacy/secure-regions` | degenerate (empty) rects kept | canonicalRects > drops degenerate rects, normalises -0, dedupes and sorts; registry: union and change detection > emits no no-op: identical union, reordered rects, duplicate rect from a | restored, suite green |  |
| `privacy/secure-regions` | capRects always merges | - | n/a | EQUIVALENT/unobservable. near-equivalent: with n <= max the group size is 1, so the output differs only by ordering/dedupe of an already canonical list |
| `privacy/secure-regions` | capRects bounding box misses right edge (under-covers) | per-publish rectangle cap (native MAX_RECTS_PER_PUBLISH = 4096; over it native rejects and keeps the OLD lane ; per-publish rectangle cap (native MAX_RECTS_PER_PUBLISH = 4096; over it native rejects and keeps the OLD lane  | restored, suite green |  |
| `privacy/secure-regions` | clock moving backwards never due | R4-1: no microtask/macrotask loops on stale or an unreadable token (reviewer probes 5b/6b) > S6 a clock that s | restored, suite green |  |
| `privacy/secure-regions` | handlePageChanged after dispose still runs | registry.dispose() (runtime teardown) > handlePageChanged() after dispose resolves without refreshing the toke | restored, suite green |  |
| `privacy/secure-regions` | stale handler always re-asserts | - | n/a | EQUIVALENT/unobservable. not distinguishable by timing: the re-assert window and the lane back-off window use the same back-off function; no test could be written that fails only on this mutation |
| `privacy/secure-regions` | unchanged rects resent every flush | registry: union and change detection > the FIRST publish for a surface/display crosses even when empty; registry: union and change detection > the first publish is per surface AND per display | restored, suite green |  |
| `privacy/secure-regions` | invalidateAll leaves older send's seq | SecureRegionRegistry: teardown and invalidation edges > invalidateAll(): the failure of a pre-invalidation sen | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `privacy/secure-regions` | late failure after dispose re-arms retries | SecureRegionRegistry: teardown and invalidation edges > a stale rejection that lands after dispose logs nothin | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `privacy/secure-regions` | superseded send confirms the lane | retry back-off and unsettled sends (A20, round 3) > a send unsettled for more than UNSETTLED_TICKS counts as f; stale sends and invalidation (kills seq-guard mutants) > after invalidateAll, a LATE acceptance of the pre-inv | restored, suite green |  |
| `privacy/secure-regions` | track() does not measure immediately | tracker: measurement timing > measures at track() and again before the first paint; tracker: measurement timing > re-measures on the timer with no layout event, at <= 100 ms | restored, suite green |  |
| `privacy/secure-regions` | measure failure unpublishes rect (fail open) | tracker: fail closed > keeps the LAST published rectangle when measure throws, logs once with the class only; tracker: fail closed > a failing element does not stop its neighbours from updating | restored, suite green |  |
| `privacy/secure-regions` | detached element still measured | tracker: production adapters > domMeasure returns the rect UNROUNDED and [] for a detached element | restored, suite green |  |
| `privacy/secure-regions` | non-finite DOM rect published | tracker: production adapters > domMeasure throws (so the tracker fails closed) on a non-finite coordinate | restored, suite green |  |
| `privacy/secure-regions` | tracker interval unclamped | tracker: measurement timing > clamps the interval into [MIN, MAX] | restored, suite green |  |
| `privacy/secure-regions` | empty surface name accepted by track() | tracker: fail closed > never throws on invalid track arguments | restored, suite green |  |
| `privacy/secure-regions` | release of surface not sent | registry: surfaces > releaseSurface drops the lane, tells native, and the next publish is a FIRST publish agai; registry: native failure (fail closed) > a failed release is retried | restored, suite green |  |
| `privacy/secure-regions` | needsRetry true after dispose | - | n/a | EQUIVALENT/unobservable. equivalent: dispose clears every flag and lane that needsRetry reads |
| `tools/privacy/raw-messages` | nested block comments not nested | clean fixtures: none may be flagged > kotlin > nested comment hiding code; the lexer > fails closed on unterminated input instead of guessing | restored, suite green |  |
| `tools/privacy/raw-messages` | unterminated string not an error | raw-messages scanner: fail-closed edges > a newline inside a single-line string literal is a lex error, not a  | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `tools/privacy/raw-messages` | errorClassName(e) no longer an allowed stripped form | clean fixtures: none may be flagged > ts > errorClassName helper | restored, suite green |  |
| `tools/privacy/raw-messages` | member access r.error flagged as an error name | reviewer snippet classes (round 3) > ts: const r = { error: false }; reject(r.error ? "a" : "b") -> flagged=fa; more round-3 fixtures > ts: reject(r.error ? "a" : "b") -> flagged=false (member error) | restored, suite green |  |
| `tools/privacy/raw-messages` | error.code / key-position uses flagged | round 5 fixtures > swift: do { try x() } catch { call.reject(String((error as NSError).code)) } -> flagged=fal; round 5 fixtures > swift: do { try x() } catch { print("\((error as NSError).code)") } -> flagged=false (code  | restored, suite green |  |
| `tools/privacy/raw-messages` | ts .reason in sink call not reported | reviewer snippet classes (round 3) > ts: Promise.allSettled(ps).then((rs) => rs.forEach((r) => r.status === "r | restored, suite green |  |
| `tools/privacy/raw-messages` | catch(console.error) function-reference sink not reported | round 5 fixtures > ts: p.catch(console.error) -> flagged=true (catch(console.error)); round 5 fixtures > ts: p.catch(console.error.bind(console)) -> flagged=true (catch(console.error.bind)) | restored, suite green |  |
| `tools/privacy/raw-messages` | nothing scanned still passes | raw-messages scanner: fail-closed edges > a package where nothing was scanned says so on stderr and exits 1 | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `tools/privacy/raw-messages` | unreadable files do not fail the scan | package scan: as it ships (a clean package passes, each hostile fixture fails) > FAILS on a language/extension; package scan: as it ships (a clean package passes, each hostile fixture fails) > FAILS on a file the lexer can | restored, suite green |  |
| `tools/privacy/raw-messages` | symlinks followed/ignored silently | package scan: as it ships (a clean package passes, each hostile fixture fails) > a symlink is unreadable (its  | restored, suite green |  |
| `tools/privacy/raw-messages` | reflective-message rule removed | hostile fixtures: every one must be flagged > java > reflective getMessage; hostile fixtures: every one must be flagged > swift > reflective valueForKey | restored, suite green |  |
| `tools/privacy/raw-messages` | += error concat rule removed | hostile fixtures: every one must be flagged > ts > += concatenation; package scan: as it ships (a clean package passes, each hostile fixture fails) > ts: += concatenation fails th | restored, suite green |  |
| `tools/privacy/raw-messages` | unknown CLI options accepted | CLI > an unknown -- option is a usage error (exit 2) in every position, so a misspelt --strict can never run n | restored, suite green |  |
| `core/errors` | arbitrary native error code text passed through | no-throw guarantees > bridge rejections and sync throws never escape; diagnostics carry codes only; bridge reject codes (closed reason set, contract rules) > an unknown reason or a malformed code becomes `<oper | restored, suite green |  |
| `core/errors` | unsanitised class name returned | core/errors: diagnostics are code-and-class only > errorClass refuses a constructor name that is not a plain i | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `core/errors` | diag prints 'undefined' without detail | core/errors: diagnostics are code-and-class only > diag prints exactly "bugsee: <operation>" when there is no  | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `core/deps` | cleanText falls back to raw text | data requests > a Safety that yields non-string JSON also fails closed | restored, suite green |  |
| `core/deps` | default timer delay doubled | data requests > answers hasPayload=false at 400 ms when the handler hangs, exactly once, and ignores the late ; filters: fail closed > a hanging filter is dropped at the deadline (default 9 s) and a late answer is ignored | restored, suite green |  |
| `core/deps` | default clearTimeout is a no-op | filters: fail closed > deadline is configurable and the timer is cleared when the filter answers; data requests > the timer is cleared when the handler answers in time (exactly once, no second reply at 400 ms | restored, suite green |  |
| `core/native` | web fallback resolves instead of rejecting unavailable | native bridge registration > the web implementation rejects every call with a code only; listeners are harmles | restored, suite green |  |
| `core/native` | web fallback addListener rejects | native bridge registration > the web implementation rejects every call with a code only; listeners are harmles; pageChanged (A22) > the web fallback accepts a pageChanged listener as a harmless no-op | restored, suite green |  |
| `core/native` | nativeBridge not cached | native bridge registration > registers BugseeWrapperBridge exactly once, lazily | restored, suite green |  |
| `core/native` | web bridge lacks channelNow | native bridge registration > the web implementation rejects every call with a code only; listeners are harmles | restored, suite green |  |
| `core/bridge` | plugin registration name changed | native bridge registration > registers BugseeWrapperBridge exactly once, lazily | restored, suite green |  |
| `core/index` | errorClass export dropped | core barrel: the public runtime surface is exported > exposes every runtime value the plugin entry relies on | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `core/index` | DataRequests export dropped | createRuntime wiring > start() refines identity, subscribes to the three native events and seeds status and pa; createRuntime wiring > a log produced before the SDK accepts data is held, then submitted when Launching arriv | restored, suite green |  |
| `core/index` | statusForEvent export dropped | core barrel: the public runtime surface is exported > exposes every runtime value the plugin entry relies on | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `privacy/index` | options-registry no longer re-exported | the committed option tables (committed data; this pins their shape) > contain NO internal keys, no hidden flag; the committed option tables (committed data; this pins their shape) > SDK versions equal versions.json | restored, suite green |  |
| `privacy/index` | report-values no longer re-exported | attribute numbers > the printed bound is the exact decimal of 2^63, derived from BigInt; attribute numbers > rejects non-finite NaN before crossing | restored, suite green |  |

### Java (Android)

| Unit | Mutation | Red (failing tests) | Green | Note |
|---|---|---|---|---|
| `PayloadJson` | trailing garbage after JSON object accepted | > Task :bugsee-plugin:testDebugUnitTest; BridgeOpsTest > launchRejectsMalformedPayloadsAndBadTokens | restored, suite green |  |
| `SecureRectangleStore` | lane cap removed | SecureRectangleStoreTest > surfacesBeyondTheCapAreServedFailClosedNeverAsNothing; SecureRectangleStoreTest > overflowTrackingIsBoundedButStillServedFailClosed | restored, suite green |  |
| `SecureRectangleStore` | overflow not signalled by a fail-closed rectangle | SecureRectangleStoreTest > surfacesBeyondTheCapAreServedFailClosedNeverAsNothing; SecureRectangleStoreTest > overflowTrackingIsBoundedButStillServedFailClosed | restored, suite green |  |
| `SecureRectangleStore` | new page does not start main as unknown | SecureRectangleStoreTest > startNewPageKeepsOnlyAnUnknownMainAndClearsOverflowAndBumpsTheGeneration; SecureRectangleStoreTest > thePageCheckAndTheWriteAreOneAtomicStep | restored, suite green |  |
| `SecureRectangleStore` | lane of another display included | SecureRectangleStoreTest > aLaneOnAnotherDisplayIsNotServedHere; SecureRectangleStoreTest > versionIsPerDisplay | restored, suite green |  |
| `SecureRectangleStore` | dpr/density mismatch tolerated | SecureRectangleStoreTest > aDprFarFromTheSampledDensityFailsClosed | restored, suite green |  |
| `SecureRectangleStore` | pinch-zoom viewport scale tolerated | SecureRectangleStoreTest > viewportScaleOtherThanOneOrMissingFailsClosed | restored, suite green |  |
| `SecureRectangleStore` | left edge rounds inward | SecureRectangleStoreTest > convertsWithDprBeforeRoundingOutward; SecureRectangleStoreTest > originIsTheLatestSampleAndAddedBeforeRounding | restored, suite green |  |
| `SecureRectangleStore` | right edge rounds inward | SecureRectangleStoreTest > convertsWithDprBeforeRoundingOutward; SecureRectangleStoreTest > originIsTheLatestSampleAndAddedBeforeRounding | restored, suite green |  |
| `SecureRectangleStore` | version bumps on every serve | SecureRectangleStoreTest > servedBuffersAreImmutableSnapshots; SecureRectangleStoreTest > versionIsPerDisplay | restored, suite green |  |
| `SecureRectangleStore` | version wrap can hit the UNKNOWN sentinel | SecureRectangleStoreTest > versionNeverIsZeroEvenAfterWrapAround | restored, suite green |  |
| `SecureRectangleStore` | unknown lane with no rects skipped | SecureRectangleStoreTest > aStalePublishForMainOnlyMarksItUnknown; SecureRectangleStoreTest > startNewPageKeepsOnlyAnUnknownMainAndClearsOverflowAndBumpsTheGeneration | restored, suite green |  |
| `SecureRectangleStore` | releasing main is ignored (stays covered?) | BridgeGlueTest > publishAndReleaseReadTheContractFields; SecureRectangleStoreTest > releasingMainMakesItUnknownNeverUncovered | restored, suite green |  |
| `EmitterHub` | overflow drops newest instead of oldest | WrapperRegistryTest > lifecycleBufferIsBoundedAndKeepsTheNewest | restored, suite green |  |
| `EmitterHub` | events delivered before JS listener attached | WrapperRegistryTest > nothingIsDeliveredUntilAListenerAttachesThenTheBufferDrainsInOrder; WrapperRegistryTest > aLiveEventDuringTheDrainQueuesBehindTheBufferedOnes | restored, suite green |  |
| `EmitterHub` | status not tracked | BridgeGlueTest > getStatusReturnsTheNativeTransition; WrapperRegistryTest > statusIsTheLastTransitionRecordedEvenWithNoListener | restored, suite green |  |
| `EmitterHub` | data request emitted with no JS listener | BridgeGlueTest > aDataRequestReachesJsOnlyWhenADataRequestListenerExists; DataRequestBrokerTest > noJsListenerMeansNullRightAwayAndNothingIsEmitted | restored, suite green |  |
| `EmitterHub` | non-finite number leaks as JSON text | MutationSurvivorsTest > nonFiniteLifecycleDataIsNeverSerialised | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `EmitterHub` | clearEmitter ignores which emitter | MutationSurvivorsTest > clearingADifferentEmitterLeavesTheCurrentOneAttached | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `EmitterHub` | setEmitter(null) keeps listening | MutationSurvivorsTest > aReplacedEmitterMustAttachItsOwnListenerBeforeReceivingEvents | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `DataRequestBroker` | pending cap removed | DataRequestBrokerTest > pendingRequestsAreBounded | restored, suite green |  |
| `DataRequestBroker` | non view-hierarchy types forwarded to JS | DataRequestBrokerTest > unknownTypeIsAnsweredNullWithoutInvolvingJs | restored, suite green |  |
| `DataRequestBroker` | hasPayload=false payload not nulled | DataRequestBrokerTest > hasPayloadFalseIsTheNullAnswer | restored, suite green |  |
| `DataRequestBroker` | no listener: request waits for the deadline | DataRequestBrokerTest > noJsListenerMeansNullRightAwayAndNothingIsEmitted; DataRequestBrokerTest > theDeadlineAnswersNullOffTheCallingThreadAndALateReplyIsDiscarded | restored, suite green |  |
| `DataRequestBroker` | deadline 100x longer | MutationSurvivorsTest > theBrokerDeadlineIsTheConfiguredOneNotALongerOne | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `PayloadJson` | non-object top-level JSON accepted (NPE/ClassCast) | - | n/a | EQUIVALENT/unobservable. equivalent: the ClassCastException is caught by the RuntimeException handler and yields null |
| `PayloadJson` | fractional / huge numbers accepted as integers | BridgeOpsTest > thePageTokenIsRequiredAndMustBeAnInteger; MappingsTest > logSourcesFollowTheSdksRawValuesAndOnlyTheFiveAcceptedPass | restored, suite green |  |
| `PayloadJson` | non-finite numbers accepted | MutationSurvivorsTest > nonFiniteNumbersAreNotNumbers | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `PayloadJson` | JSON null kept as sentinel object | ChannelBridgeTest > breadcrumbMapsLevelByNameAndAlwaysSubmitsWithRequiresFilteringTrue | restored, suite green |  |
| `PayloadJson` | string() coerces non-strings | MutationSurvivorsTest > stringReadsOnlyRealStrings | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `LaunchOptions` | internal ($$) options allowed | OptionsGateTest > theInternalMarkerRuleHoldsEvenIfAnInternalKeyEverReachedTheList | restored, suite green |  |
| `LaunchOptions` | crash-signals type not enforced (the mask itself is optional since A50) | OptionsGateTest > crashSignalsMustBeAnInteger; BridgeOpsTest > launchWithoutACrashMaskSendsNoMaskSoTheSdkDefaultApplies | restored, suite green | tests renamed or redefined by #75 (A50); this mutation was not re-run |
| `LaunchOptions` | bad boolean coerced to false | OptionsGateTest > typesAreChecked | restored, suite green |  |
| `LaunchOptions` | int32 range unchecked | OptionsGateTest > typesAreChecked | restored, suite green |  |
| `LaunchOptions` | enum names case-insensitive | OptionsGateTest > enumsAreForwardedAsTheirConstantNamesAndOnlyKnownNamesPass | restored, suite green |  |
| `LaunchOptions` | invalid value silently skipped instead of rejecting launch | OptionsGateTest > typesAreChecked; OptionsGateTest > crashSignalsMustBeAnInteger | restored, suite green |  |
| `LaunchOptions` | null required option tolerated | - | n/a | EQUIVALENT/unobservable. unreachable branch: a null required option is already rejected by the earlier required-key check (dead code in production, see findings) | (superseded by #75: the required-key check and this branch were removed, A50)
| `WrapperIdentity` | empty/null facts not normalised to unknown | WrapperRegistryTest > jsTypeAndVersionAreIgnoredMissingBuildIsUnknownAndNonStringContextIsDropped | restored, suite green |  |
| `WrapperIdentity` | null context entries kept | MutationSurvivorsTest > identityContextDropsNullEntriesAndIsAnImmutableCopy | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `WrapperIdentity` | context mutable by callers | MutationSurvivorsTest > identityContextDropsNullEntriesAndIsAnImmutableCopy | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `WrapperIdentity` | wrapper type changed | VersionPinTest > theTypeConstantIsCapacitor; WrapperRegistryTest > initialIdentityIsTypeAndVersionOnly | restored, suite green | tests renamed or redefined by #75 (A50); this mutation was not re-run |
| `Outcome` | reason missing from reject code | BridgeGlueTest > rejectsCarryOnlyTheCode; BridgeGlueTest > channelFieldNames | restored, suite green |  |
| `Outcome` | stale reason reports as failed | BridgeGlueTest > probeOldPagePublishInFlightAcrossPageStartIsStaleAndTheNewPageIsAccepted; BridgeGlueTest > aStaleNonMainPublishStoresAndEmitsNothing | restored, suite green |  |
| `Outcome` | every outcome is ok | BridgeGlueTest > rejectsCarryOnlyTheCode; BridgeGlueTest > channelFieldNames | restored, suite green |  |
| `Outcome` | stale-main flag lost | BridgeGlueTest > aStaleMainPublishEmitsPageChangedWithTheCurrentGeneration | restored, suite green |  |
| `LifecycleNames` | a bare prefix yields empty name | WrapperRegistryTest > barePrefixIsForwardedUnchangedNotStrippedToEmpty | restored, suite green |  |
| `LifecycleNames` | null event type not guarded | WrapperRegistryTest > barePrefixIsForwardedUnchangedNotStrippedToEmpty | restored, suite green |  |
| `LifecycleNames` | prefix not derived | WrapperRegistryTest > barePrefixIsForwardedUnchangedNotStrippedToEmpty; WrapperRegistryTest > nothingIsDeliveredUntilAListenerAttachesThenTheBufferDrainsInOrder | restored, suite green |  |
| `WrapperRegistry` | failed registration keeps the new wrapper current | WrapperRegistryTest > aThrowingSdkIsReportedAndKeepsTheLastChannel | restored, suite green |  |
| `WrapperRegistry` | channel from a superseded wrapper accepted | WrapperRegistryTest > aChannelFromASupersededWrapperIsIgnored | restored, suite green |  |
| `WrapperRegistry` | null channel replaces the good one | MutationSurvivorsTest > aNullChannelNeverReplacesTheCurrentOne | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `WrapperRegistry` | rollback target lost | WrapperRegistryTest > aThrowingSdkIsReportedAndKeepsTheLastChannel | restored, suite green |  |
| `CapacitorWrapper` | lifecycle names not stripped | WrapperRegistryTest > nothingIsDeliveredUntilAListenerAttachesThenTheBufferDrainsInOrder; WrapperRegistryTest > lifecycleStripsThePrefixOnceAndForwardsUnknownNamesUnchanged | restored, suite green |  |
| `CapacitorWrapper` | data requests never reach JS | BridgeGlueTest > dataReplyReadsTheHasPayloadField; BridgeGlueTest > pageStartDoesNotPurgeListenersSoTheNewPagesOwnListenersSurvive | restored, suite green |  |
| `CapacitorWrapper` | channel never handed to registry | BridgeGlueTest > channelFieldNames; BridgeGlueTest > publishAndReleaseReadTheContractFields | restored, suite green |  |
| `CapacitorWrapper` | secure rectangles not served | MutationSurvivorsTest > theWrapperServesTheSecureRectanglesOfItsOwnStore | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `CapacitorWrapper` | null completion callback not guarded | - | n/a | EQUIVALENT/unobservable. equivalent: the NPE is caught by the surrounding Throwable handler (only a diagnostic differs) |
| `CapacitorWrapper` | report handler never completes (blocks the SDK) | WrapperRegistryTest > reportHandlersAlwaysCompleteAndEditNothing | restored, suite green |  |
| `BridgeOps` | non-string context values kept | WrapperRegistryTest > jsTypeAndVersionAreIgnoredMissingBuildIsUnknownAndNonStringContextIsDropped | restored, suite green |  |
| `BridgeOps` | JS can set the wrapper version | WrapperRegistryTest > jsTypeAndVersionAreIgnoredMissingBuildIsUnknownAndNonStringContextIsDropped | restored, suite green |  |
| `BridgeOps` | empty token accepted | BridgeOpsTest > launchRejectsMalformedPayloadsAndBadTokens | restored, suite green |  |
| `BridgeOps` | launch can answer twice | MutationSurvivorsTest > aLaunchCallbackThatFiresTwiceAnswersOnce | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `BridgeOps` | launch failure reported as success | BridgeOpsTest > launchFailureIsCodeOnly | restored, suite green |  |
| `BridgeOps` | payload type unchecked when hasPayload | BridgeOpsTest > dataReplyValidation | restored, suite green |  |
| `BridgeOps` | unknown publish fields accepted | BridgeOpsTest > aClaimFieldIsAnUnknownFieldAndInvalid; BridgeOpsTest > everyAttributableInvalidPublishFailsMainClosed | restored, suite green |  |
| `BridgeOps` | rect count cap removed | BridgeOpsTest > anOverCapPublishFailsMainClosedInsteadOfLeavingTheOldRectsInForce | restored, suite green |  |
| `BridgeOps` | rect arity unchecked | MutationSurvivorsTest > aRectangleWithMoreThanFourNumbersIsInvalid | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `BridgeOps` | invalid publish no longer fails closed | BridgeOpsTest > anInvalidPublishForANonMainSurfaceMarksItsLaneUnknownButCreatesNothing; BridgeOpsTest > anOverCapPublishFailsMainClosedInsteadOfLeavingTheOldRectsInForce | restored, suite green |  |
| `BridgeOps` | wrapperReady without channel pretends success | BridgeOpsTest > wrapperReadyReleasesTheHoldOnTheLatestChannelOnlyAndIsIdempotent | restored, suite green |  |
| `BridgeOps` | stale main publish loses the pageChanged signal | BridgeGlueTest > aStaleMainPublishEmitsPageChangedWithTheCurrentGeneration | restored, suite green |  |
| `BridgeOps` | missing dpr/scale defaulted to 1 (fail open) | BridgeOpsTest > aPublishWithoutDprOrScaleIsAcceptedButTheSurfaceFailsClosed | restored, suite green |  |
| `ChannelBridge` | non-string log message accepted | ChannelBridgeTest > logWithoutAMessageIsInvalid | restored, suite green |  |
| `ChannelBridge` | out-of-byte source wraps | MutationSurvivorsTest > aSourceOutsideTheByteRangeIsCustomNotWrapped | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `ChannelBridge` | negative timestamp forwarded | MappingsTest > timestampRules | restored, suite green |  |
| `ChannelBridge` | unknown network fields accepted | ChannelBridgeTest > networkEventSchemaRejectsUnknownFieldsAndAcceptsRedirectedUrl | restored, suite green |  |
| `ChannelBridge` | network field types unchecked | ChannelBridgeTest > networkFieldsOfTheWrongTypeAreInvalidNotCoerced; ChannelBridgeTest > theFiveBodyAbsenceReasonsOfTheContractAreAccepted | restored, suite green |  |
| `ChannelBridge` | body absence reason unchecked | ChannelBridgeTest > networkFieldsOfTheWrongTypeAreInvalidNotCoerced; ChannelBridgeTest > theFiveBodyAbsenceReasonsOfTheContractAreAccepted | restored, suite green |  |
| `ChannelBridge` | bad websocket event type accepted | ChannelBridgeTest > networkEventValidation | restored, suite green |  |
| `ChannelBridge` | future breadcrumb timestamp accepted | ChannelBridgeTest > breadcrumbTimestampAbsentNonPositiveOrFutureIsStampedFromTheSdkClock | restored, suite green |  |
| `ChannelBridge` | unknown breadcrumb fields accepted | ChannelBridgeTest > breadcrumbValidation | restored, suite green |  |
| `ChannelBridge` | non-object breadcrumb data accepted | ChannelBridgeTest > breadcrumbValidation | restored, suite green |  |
| `ChannelBridge` | breadcrumb requiresFiltering false (bypasses native filters) | ChannelBridgeTest > breadcrumbMapsLevelByNameAndAlwaysSubmitsWithRequiresFilteringTrue; ChannelBridgeTest > aRequiresFilteringFieldIsToleratedAndIgnored | restored, suite green |  |
| `ChannelBridge` | network event requiresFiltering false | ChannelBridgeTest > networkEventIsAlwaysSubmittedWithRequiresFilteringTrue | restored, suite green |  |
| `ChannelBridge` | now() without channel not unavailable | ChannelBridgeTest > callsWithoutAChannelAreDroppedNotThrown | restored, suite green |  |
| `ChannelBridge` | absence reason not whitelisted at mapping | - | n/a | EQUIVALENT/unobservable. equivalent: the SDK lookup returns null for an unknown name |
| `ChannelBridge` | zero network timestamp forwarded | MutationSurvivorsTest > aZeroNetworkTimestampIsStampedFromTheSdkClock | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `BridgeGlue` | every listener add drains lifecycle buffer | BridgeGlueTest > onlyALifecycleListenerDrainsTheBuffer | restored, suite green |  |
| `BridgeGlue` | commit starts page even without commit hook | BridgeGlueTest > api22FallbackBumpsAtPageStartAndIgnoresCommit | restored, suite green |  |
| `BridgeGlue` | page start double-counts with commit hook | BridgeGlueTest > aClientReplacedAfterLoadMakesNavigationStartBumpAgainAndAReinstalledOneStopsIt; BridgeGlueTest > aCommitBumpsMarksMainUnknownEmitsAndMakesTheOldDocumentsPublishStale | restored, suite green |  |
| `BridgeGlue` | renderer death not a new page | BridgeGlueTest > pageStartDropsNonMainLanesAndTheOverflowSet; BridgeGlueTest > pageStartAndRendererLossEmitPageChangedOnlyWithAListener | restored, suite green |  |
| `BridgeGlue` | pageChanged emitted without listener | BridgeGlueTest > pageStartAndRendererLossEmitPageChangedOnlyWithAListener; BridgeGlueTest > pageStartDoesNotPurgeListenersSoTheNewPagesOwnListenersSurvive | restored, suite green |  |
| `BridgeGlue` | probe failure assumes commit hook | BridgeGlueTest > aProbeThatThrowsFallsBackToTheStricterPageStartBump | restored, suite green |  |
| `BridgeGlue` | getStatus returns constant page | BridgeGlueTest > probeOldPagePublishInFlightAcrossPageStartIsStaleAndTheNewPageIsAccepted; BridgeGlueTest > getStatusReportsThePageGeneration | restored, suite green |  |
| `BridgeGlue` | destroy leaves emitter attached | MutationSurvivorsTest > destroyingTheGlueDetachesItFromTheHub | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `BridgeGlue` | null probe not defaulted | - | n/a | EQUIVALENT/unobservable. equivalent: a null probe throws inside commitActive, which is caught and treated as false |
| `BridgeGlue` | channelNow failure resolves with ms 0 | MutationSurvivorsTest > channelNowWithoutAChannelRejectsInsteadOfResolvingZero | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `AndroidDisplayEnvironment` | resample not throttled | AndroidDisplayEnvironmentTest > requestResampleIsPostedToTheUiThreadAndThrottled | restored, suite green |  |
| `AndroidDisplayEnvironment` | detached view keeps its last sample (fail open) | AndroidDisplayEnvironmentTest > detachResetsTheSampleToUnknownAndStopsObserving | restored, suite green |  |
| `AndroidDisplayEnvironment` | unbind of a replaced view removes the new binding | AndroidDisplayEnvironmentTest > unbindingADifferentViewDoesNothing | restored, suite green |  |
| `AndroidDisplayEnvironment` | null surface/view bound | MutationSurvivorsTest > bindingANullSurfaceOrViewIsIgnored | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `AndroidDisplayEnvironment` | unattached view sampled | MutationSurvivorsTest > aPreDrawOnAViewThatDetachedWithoutACallbackIsUnknown | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `AndroidDisplayEnvironment` | size/density changes do not refresh sample | MutationSurvivorsTest > aChangedDensityOrHeightRefreshesTheSample | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `AndroidDisplayEnvironment` | bind never runs inline on UI thread | AndroidDisplayEnvironmentTest > unbindStopsSamplingAndRebindingReplacesTheOldBinding; AndroidDisplayEnvironmentTest > detachUnregistersTheSystemListeners | restored, suite green |  |
| `AndroidDisplayEnvironment` | replaced binding not stopped (leak) | AndroidDisplayEnvironmentTest > unbindStopsSamplingAndRebindingReplacesTheOldBinding | restored, suite green |  |
| `AndroidDisplayEnvironment` | display read on detached view | - | n/a | EQUIVALENT/unobservable. equivalent: update() already yields no sample for a detached view (defence in depth) |
| `CommitAwareWebViewClient` | API<23 reported as commit-aware | BridgeGlueTest > theCommitProbeIsActiveOnlyOnApi23WithOurClient | restored, suite green |  |
| `CommitAwareWebViewClient` | any client counts as commit-aware | BridgeGlueTest > theCommitProbeIsActiveOnlyOnApi23WithOurClient | restored, suite green |  |
| `CommitAwareWebViewClient` | commit visible never reported | BridgeGlueTest > theCommitClientCallsTheGlue | restored, suite green |  |
| `PageListener` | page start never reported | PageListenerTest > pageStartedFailsTheMainSurfaceClosed | restored, suite green |  |
| `PageListener` | renderer gone never reported | PageListenerTest > rendererGoneFailsTheMainSurfaceClosedAndLeavesTheDefaultHandling | restored, suite green |  |
| `PageListener` | renderer-gone handled flag swallowed | PageListenerTest > rendererGoneFailsTheMainSurfaceClosedAndLeavesTheDefaultHandling | restored, suite green |  |
| `WrapperEarlyRegistrationProvider` | early registration not performed | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: the real SDK registration sink fails there and the failure is swallowed by design |
| `WrapperRuntime` | wrapper bound to a different runtime | BridgeGlueTest > getStatusReturnsTheNativeTransition; BridgeGlueTest > channelFieldNames | restored, suite green |  |
| `WrapperRuntime` | broker bound to a different hub | BridgeGlueTest > dataReplyReadsTheHasPayloadField; BridgeGlueTest > pageStartDoesNotPurgeListenersSoTheNewPagesOwnListenersSurvive | restored, suite green |  |
| `WrapperRuntime` | secure store has no environment | BridgeGlueTest > aClientReplacedAfterLoadMakesNavigationStartBumpAgainAndAReinstalledOneStopsIt; BridgeGlueTest > pageStartDropsNonMainLanesAndTheOverflowSet | restored, suite green |  |
| `Diag` | unknown class not handled | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: android.util.Log is a stub, output is not observable |
| `Diag` | log tag changed | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: android.util.Log is a stub, output is not observable |
| `DisplayEnvironment` | sample x/y swapped | AndroidDisplayEnvironmentTest > aLayoutPassRereadsThePositionButDoesNotQueryTheDisplayServiceOnceASampleExists; AndroidDisplayEnvironmentTest > preDrawAndLayoutCallbacksRefreshTheSample | restored, suite green |  |
| `DisplayEnvironment` | sample width/height swapped | AndroidDisplayEnvironmentTest > theFirstLayoutStillProducesACompleteSampleWhenAttachGaveNone; AndroidDisplayEnvironmentTest > bindingAnAttachedViewSamplesOriginDisplayBoundsAndDensity | restored, suite green |  |
| `GeneratedOptions` | an enum constant dropped from the allow-list | MutationSurvivorsTest > everyJavaOptionEntryMatchesTheTypeScriptRegistryInTypeAndEnumNames | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `GeneratedOptions` | option type changed | BridgeOpsTest > launchForwardsGatedOptionsOnly; OptionsGateTest > typesAreChecked | restored, suite green |  |
| `BugseeWrapperBridge` | commit client replaces customised clients | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: needs a real Capacitor bridge and Build.VERSION.SDK_INT >= 23 |
| `BugseeWrapperBridge` | lifecycle drain never triggered by listener add | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: the Plugin class needs the Android runtime |
| `BugseeWrapperBridge` | destroy leaves glue attached | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: the Plugin class needs the Android runtime |
| `AndroidUiThread` | isCurrent always true | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: needs a real Looper |
| `AndroidUiThread` | clock constant | - | n/a | EQUIVALENT/unobservable. not testable on the JVM: needs SystemClock |

### Swift (iOS)

| Unit | Mutation | Red (failing tests) | Green | Note |
|---|---|---|---|---|
| `BridgeFailure` | reason missing from reject code | ChannelTests.testBodyAbsenceReasonsMapToTheSdkSymbolsAndKeepTheFiveWireStrings; ChannelTests.testBreadcrumbRejectsMalformedPayloads | restored, suite green |  |
| `Constants` | wrapper type changed | IdentityTests.testConstants | restored, suite green |  |
| `Constants` | lifecycle prefix changed | LifecycleTests.testALiveEventDoesNotOvertakeBufferedOnesEvenIfTheListenerIsAlreadyUp; LifecycleTests.testAnEventMissedAfterTheFirstListenerIsDroppedNotBufferedAgain | restored, suite green |  |
| `Constants` | default data deadline 100x | DataRequestTests.testTheDeadlineAnswersNilOffMainAndALateReplyIsDiscarded | restored, suite green |  |
| `Constants` | rect cap raised | RectangleTests.testAnOverCapPublishFailsClosedAndTheCapIs4096 | restored, suite green |  |
| `Constants` | stop deadline 100x | MutationSurvivorsTests.testTheStopSafetyDeadlineAndTheLaneCapKeepTheirDocumentedValues | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `Constants` | launch wrapper-info key changed | LaunchTests.testForwardsOptionsAndSetsWrapperInfoType; LaunchTests.testTheOptionsObjectKeepsWrapperInfoAndEveryOptionKey | restored, suite green |  |
| `SDKSeams` | synchronous launch refusal ignored | LaunchTests.testLaunchBoxOnlyCountsARefusalReportedWhileLaunchIsStillRunning | restored, suite green |  |
| `SDKSeams` | refused flag unused | - | n/a | EQUIVALENT/unobservable. not testable without launching the real SDK (RealDriver); LaunchBox itself is now tested |
| `SDKSeams` | nil launch result treated as success | - | n/a | EQUIVALENT/unobservable. not testable without launching the real SDK (RealDriver) |
| `SDKSeams` | started callback not reported | - | n/a | EQUIVALENT/unobservable. not testable without launching the real SDK (RealDriver) |
| `SDKSeams` | breadcrumb category not set (no-timestamp path) | ChannelTests.testSdkStampedBreadcrumbCarriesTheSdkClockAndEveryField | restored, suite green |  |
| `SDKSeams` | stop completion never called | - | n/a | EQUIVALENT/unobservable. not testable without a launched real SDK (RealDriver) |
| `NetworkWire` | unknown fields accepted | ChannelTests.testNetworkEventRejectsUnknownFieldsAndMalformedPayloads | restored, suite green |  |
| `NetworkWire` | response code range unchecked | ChannelTests.testSizeAndBodyByteSizeAreNonNegativeIntegersAndResponseCodeIsZeroOr100To599 | restored, suite green |  |
| `NetworkWire` | body absence reason unchecked | ChannelTests.testBodyAbsenceReasonsMapToTheSdkSymbolsAndKeepTheFiveWireStrings; ChannelTests.testNetworkEventRejectsUnknownFieldsAndMalformedPayloads | restored, suite green |  |
| `NetworkWire` | abort maps to complete | ChannelTests.testStagesMapByNameOntoTheSdkConstants | restored, suite green |  |
| `NetworkWire` | websocket create becomes invalid instead of dropped | ChannelTests.testStagesWithNoIosSlotAreAcceptedAndNotSubmitted | restored, suite green |  |
| `NetworkWire` | non-string header values coerced | ChannelTests.testNetworkEventRejectsUnknownFieldsAndMalformedPayloads | restored, suite green |  |
| `NetworkWire` | negative size accepted | ChannelTests.testSizeAndBodyByteSizeAreNonNegativeIntegersAndResponseCodeIsZeroOr100To599 | restored, suite green |  |
| `NetworkWire` | unknown stages accepted | ChannelTests.testNetworkEventRejectsUnknownFieldsAndMalformedPayloads; ChannelTests.testTheStageSpellingIsPinnedAndCaseSensitive | restored, suite green |  |
| `NetworkWire` | before/redirect map to complete | ChannelTests.testStagesMapByNameOntoTheSdkConstants | restored, suite green |  |
| `NetworkWire` | response code dropped | ChannelTests.testNetworkEventUsesThePublicInitializerAndAlwaysRequiresFiltering | restored, suite green |  |
| `BridgeFailure` | reason missing from code | ChannelTests.testBodyAbsenceReasonsMapToTheSdkSymbolsAndKeepTheFiveWireStrings; ChannelTests.testBreadcrumbRejectsMalformedPayloads | restored, suite green |  |
| `BridgeFailure` | stale reports as failed | PluginTests.testAStaleMainPublishReachesAPageChangedListenerOnlyIfOneExists; RectangleTests.testAPublishForAnotherPageIsStaleStoresNothingAndFailsClosed | restored, suite green |  |
| `BridgeFailure` | unavailable reports as failed | ChannelTests.testCallsBeforeARegisteredChannelAreDroppedSilently; ChannelTests.testLogFallsBackToTheFourArgumentFormOnAnOlderChannel | restored, suite green |  |
| `JSONPayload` | booleans indistinguishable from numbers | LaunchTests.testACrashMaskThatIsGivenMustStillBeANumber; PluginTests.testIntegralNumbersArriveAsEitherIntOrDouble | restored, suite green | tests renamed or redefined by #75 (A50); this mutation was not re-run |
| `JSONPayload` | non-finite numbers accepted | MutationSurvivorsTests.testNonFiniteNumbersAreNotNumbersAndNotLifecycleData | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `JSONPayload` | fractional numbers accepted as integers | RectangleTests.testPageTokenIsRequiredAndMustBeAnInteger | restored, suite green |  |
| `JSONPayload` | non-finite lifecycle data serialised | - | n/a | EQUIVALENT/unobservable. equivalent: JSONSerialization already refuses a NaN/Infinity array (redundant guard) |
| `JSONPayload` | JSON null kept as a value | ChannelTests.testNetworkEventUsesThePublicInitializerAndAlwaysRequiresFiltering; ChannelTests.testNullDataIsAccepted | restored, suite green |  |
| `JSONPayload` | non-object JSON accepted as empty object | IdentityTests.testMalformedPayloadsAreInvalid | restored, suite green |  |
| `DataRequestBroker` | unknown data types forwarded to JS | DataRequestTests.testUnknownTypeIsAnsweredNilOnTheSpotWithoutJS | restored, suite green |  |
| `DataRequestBroker` | request emitted with no JS listener | DataRequestTests.testNoJsListenerMeansNilAtOnceAndNothingIsEmitted; PluginTests.testDataRequestWithoutAJsListenerIsAnsweredNilAtOnce | restored, suite green |  |
| `DataRequestBroker` | deadline 100x longer | DataRequestTests.testASlowEmitDoesNotDelayTheDeadline; DataRequestTests.testTheDeadlineAnswerComesOffMain | restored, suite green |  |
| `DataRequestBroker` | late reply reported as delivered | MutationSurvivorsTests.testReplyReportsWhetherItAnsweredARequest | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `DataRequestBroker` | payload never delivered | DataRequestTests.testVhIsForwardedToJsAndTheReplyReachesTheSdk | restored, suite green |  |
| `DataRequestBroker` | deadline timer not cancelled | - | n/a | EQUIVALENT/unobservable. equivalent: the entry is removed first, so a late timer finds nothing |
| `WrapperAdapter` | buffer overflow drops newest | LifecycleTests.testBufferKeepsTheNewest32 | restored, suite green |  |
| `WrapperAdapter` | events buffered after a listener existed | LifecycleTests.testAnEventMissedAfterTheFirstListenerIsDroppedNotBufferedAgain | restored, suite green |  |
| `WrapperAdapter` | Stopped reports running | RectangleTests.testLifecycleEventsDriveTheStoppedFlag | restored, suite green |  |
| `WrapperAdapter` | lifecycle prefix not stripped | LifecycleTests.testALiveEventDoesNotOvertakeBufferedOnesEvenIfTheListenerIsAlreadyUp; LifecycleTests.testAnEventMissedAfterTheFirstListenerIsDroppedNotBufferedAgain | restored, suite green |  |
| `WrapperAdapter` | live event overtakes buffered ones | MutationSurvivorsTests.testALiveLifecycleEventNeverOvertakesOnesStillBuffered | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `WrapperAdapter` | drain drops events when emitter refuses | LifecycleTests.testALiveEventDoesNotOvertakeBufferedOnesEvenIfTheListenerIsAlreadyUp; LifecycleTests.testBufferKeepsTheNewest32 | restored, suite green |  |
| `WrapperAdapter` | early registration replaces an existing wrapper | IdentityTests.testSecondEarlyRegistrationIsANoOp | restored, suite green |  |
| `WrapperAdapter` | identical identity re-registered | IdentityTests.testAnUnchangedIdentityDoesNotChurnTheChannel | restored, suite green |  |
| `WrapperAdapter` | secure rectangles not served | IdentityTests.testRectanglesSurviveReplacingTheWrapper | restored, suite green |  |
| `WrapperAdapter` | channel never stored | ChannelTests.testBodyAbsenceReasonsMapToTheSdkSymbolsAndKeepTheFiveWireStrings; ChannelTests.testBreadcrumbIsBuiltWithTheFactoryAndMappedByName | restored, suite green |  |
| `WrapperAdapter` | Stopped maps to launched | LifecycleTests.testStatusIsTheLastTransitionAndUnknownBeforeAny | restored, suite green |  |
| `BridgeCore` | boolean accepted as crash-signals | LaunchTests.testACrashMaskThatIsGivenMustStillBeANumber | restored, suite green | tests renamed or redefined by #75 (A50); this mutation was not re-run |
| `BridgeCore` | internal ($$) options accepted | LaunchTests.testInternalAndNonNamespacedKeysAreNeverForwarded | restored, suite green |  |
| `BridgeCore` | keys outside the option prefix accepted | LaunchTests.testInternalAndNonNamespacedKeysAreNeverForwarded; LaunchTests.testRejectsMalformedInput | restored, suite green |  |
| `BridgeCore` | launch wrapper-info type wrong | LaunchTests.testForwardsOptionsAndSetsWrapperInfoType; LaunchTests.testTheOptionsObjectKeepsWrapperInfoAndEveryOptionKey | restored, suite green |  |
| `BridgeCore` | stop safety deadline never answers | LaunchTests.testStopThatNeverCompletesRejectsAfterTheSafetyDeadline | restored, suite green |  |
| `BridgeCore` | hasPayload without payload accepted | DataRequestTests.testDataReplyValidation | restored, suite green |  |
| `BridgeCore` | rect cap removed | RectangleTests.testAnOverCapPublishFailsClosedAndTheCapIs4096 | restored, suite green |  |
| `BridgeCore` | rect arity unchecked | MutationSurvivorsTests.testARectangleWithMoreThanFourNumbersIsInvalid | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `BridgeCore` | invalid publish no longer fails closed | RectangleTests.testAnInvalidPublishForANonMainSurfaceMarksOnlyMainAndNeverCreatesALaneOrOverflow; RectangleTests.testAnInvalidPublishOnTheCurrentPageDoesNotLeaveThePreviousRectanglesInForce | restored, suite green |  |
| `BridgeCore` | stale main publish no pageChanged | PluginTests.testAStaleMainPublishReachesAPageChangedListenerOnlyIfOneExists; RectangleTests.testAStaleMainPublishEmitsPageChangedWithTheCurrentGenerationAndNonMainEmitsNothing | restored, suite green |  |
| `BridgeCore` | future breadcrumb timestamp accepted | ChannelTests.testBreadcrumbTimestampRules | restored, suite green |  |
| `BridgeCore` | breadcrumb bypasses filters | ChannelTests.testBreadcrumbIsBuiltWithTheFactoryAndMappedByName; ChannelTests.testRequiresFilteringIsNotAParameterAndIsAlwaysTrue | restored, suite green |  |
| `BridgeCore` | network event bypasses filters | ChannelTests.testNetworkEventUsesThePublicInitializerAndAlwaysRequiresFiltering | restored, suite green |  |
| `BridgeCore` | zero network timestamp not stamped | ChannelTests.testTimestampAbsentOrNonPositiveMeansTheSdkStampsNow | restored, suite green |  |
| `BridgeCore` | verbose maps to debug | ChannelTests.testLogLevelsAreTheSdkEnum | restored, suite green |  |
| `BridgeCore` | webview source maps to custom | ChannelTests.testLogMapsLevelSourceAndTimestamp | restored, suite green |  |
| `BridgeCore` | launch failure reported as success | LaunchTests.testASynchronousSdkRefusalIsLaunchFailed; LaunchTests.testForwardsOptionsAndSetsWrapperInfoType | restored, suite green |  |
| `BridgeCore` | fatal maps to warning | ChannelTests.testBreadcrumbLevelTableIsExtractedFromTheSdkSymbols | restored, suite green |  |
| `BridgeCore` | getStatus constant status | LifecycleTests.testStatusIsRecordedWithNoListenerAttached; LifecycleTests.testStatusIsTheLastTransitionAndUnknownBeforeAny | restored, suite green |  |
| `BridgeCore` | non-string context values stringified | IdentityTests.testMissingOrEmptyFactsBecomeUnknownAndNonStringContextIsDropped | restored, suite green |  |
| `BridgeCore` | build taken from the wrong field | IdentityTests.testAnUnchangedIdentityDoesNotChurnTheChannel; IdentityTests.testJsCannotChangeTheNativeTypeOrVersion | restored, suite green |  |
| `BridgeCore` | unknown publish fields accepted | RectangleTests.testAnInvalidPublishOnTheCurrentPageDoesNotLeaveThePreviousRectanglesInForce; RectangleTests.testClaimAndOtherUnknownFieldsAreRejected | restored, suite green |  |
| `BridgeCore` | empty token accepted | LaunchTests.testRejectsMalformedInput | restored, suite green |  |
| `BridgeCore` | empty reply id accepted | DataRequestTests.testDataReplyValidation | restored, suite green |  |
| `BridgeCore` | error level maps to warning | ChannelTests.testLogLevelsAreTheSdkEnum | restored, suite green |  |
| `SecureRectangles` | lane cap raised | MutationSurvivorsTests.testTheStopSafetyDeadlineAndTheLaneCapKeepTheirDocumentedValues | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `SecureRectangles` | stale publish no longer marks main unknown | RectangleTests.testAPublishForAnotherPageIsStaleStoresNothingAndFailsClosed; RectangleTests.testAStaleNonMainPublishMarksAKnownMainUnknown | restored, suite green |  |
| `SecureRectangles` | new page keeps main trusted | RectangleTests.testAPageStartRacingAPublishNeverLeavesAnOldPagesRectanglesWithTheUnknownMarkCleared; RectangleTests.testPageStartFailsClosedEvenForAnEmptyMainLane | restored, suite green |  |
| `SecureRectangles` | releasing main ignored | RectangleTests.testReleasingMainMakesItUnknownNeverUncovered | restored, suite green |  |
| `SecureRectangles` | unknown lane with no rects skipped | RectangleTests.testAStalePublishForAnUnknownMainLaneCreatesAnUnknownOne; RectangleTests.testClaimAndOtherUnknownFieldsAreRejected | restored, suite green |  |
| `SecureRectangles` | dpr/scale mismatch tolerated | RectangleTests.testDprDisagreeingWithTheScreenScaleByMoreThanFivePercentFailsClosed | restored, suite green |  |
| `SecureRectangles` | pinch-zoom viewport scale tolerated | RectangleTests.testViewportScaleOtherThanOneOrMissingFailsClosed | restored, suite green |  |
| `SecureRectangles` | left edge rounds inward | RectangleTests.testOriginAndRoundOutwardAreAppliedAfterConversion; RectangleTests.testPointsAreCssTimesDprOverScreenScale | restored, suite green |  |
| `SecureRectangles` | right edge rounds inward | RectangleTests.testOriginAndRoundOutwardAreAppliedAfterConversion; RectangleTests.testPointsAreCssTimesDprOverScreenScale | restored, suite green |  |
| `SecureRectangles` | empty rectangles emitted | RectangleTests.testClampingToTheScreenAndDroppingDegenerateRectangles | restored, suite green |  |
| `SecureRectangles` | over-cap rectangle list not collapsed | MutationSurvivorsTests.testAnOverCapRectangleListCollapsesToOneFullScreenRectangle | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `SecureRectangles` | version wraps through 0/negative | - | n/a | EQUIVALENT/unobservable. not testable without 2^31 serves (no seam to preset the version) |
| `SecureRectangles` | version never bumps on change | RectangleTests.testAnUnsampledMainSurfaceFailsClosedToTheFullScreenThenReadsOnceSampled; RectangleTests.testAnySurfaceOtherThanMainIsAnUnknownOrigin | restored, suite green |  |
| `SecureRectangles` | overflowing surfaces not covered | RectangleTests.testOverflowIsPerSurfaceAndAnUnrelatedReleaseDoesNotUnOverflowOthers | restored, suite green |  |
| `SecureRectangles` | sampling continues after SDK stopped | RectangleTests.testLifecycleEventsDriveTheStoppedFlag; RectangleTests.testStopLaunchStopCyclesDoNotLeakObservers | restored, suite green |  |
| `SecureRectangles` | main rectangles served for other displays | RectangleTests.testIosServesDisplayZeroOnlyAndIgnoresTheDisplayField | restored, suite green |  |
| `SecureRectangles` | zero screen scale usable | - | n/a | EQUIVALENT/unobservable. equivalent: a zero or negative scale already fails the density check (redundant guard) |
| `SecureRectangles` | zoomed scroll view sampled | RectangleTests.testSamplerReportsUnknownForDetachedZoomedInsetAndTransformedViews | restored, suite green |  |
| `SecureRectangles` | content insets ignored | RectangleTests.testSamplerReportsUnknownForDetachedZoomedInsetAndTransformedViews | restored, suite green |  |
| `SecureRectangles` | rotated mapping accepted | RectangleTests.testSamplerReportsUnknownForDetachedZoomedInsetAndTransformedViews | restored, suite green |  |
| `SecureRectangles` | web view without window sampled | RectangleTests.testSamplerReportsUnknownForDetachedZoomedInsetAndTransformedViews | restored, suite green |  |
| `SecureRectangles` | animating web view sampled | RectangleTests.testAPersistentAnimationFailsClosedAndTheRetryTimerIsBounded | restored, suite green |  |
| `SecureRectangles` | retry count unbounded | RectangleTests.testAPersistentAnimationFailsClosedAndTheRetryTimerIsBounded | restored, suite green |  |
| `SecureRectangles` | commit hook reinstalled on every sample | RectangleTests.testPageStartDrivesTheBridgeStateEndToEnd | restored, suite green |  |
| `SecureRectangles` | commit does not start a new page | RectangleTests.testAFailedProvisionalNavigationLeavesTheOldPageAndTheGenerationAlone; RectangleTests.testAnIframeDocumentIsNotAPageStart | restored, suite green |  |
| `SecureRectangles` | sampling off the main thread allowed | RectangleTests.testSampleOffMainIsIgnored | restored, suite green |  |
| `SecureRectangles` | run-loop observer never removed | RectangleTests.testStopLaunchStopCyclesDoNotLeakObservers | restored, suite green |  |
| `SecureRectangles` | screen fallback to main screen | MutationSurvivorsTests.testTheRealScreenMapperHasNoMappingForAViewOutsideAWindow | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `SecureRectangles` | density tolerance widened | RectangleTests.testDprDisagreeingWithTheScreenScaleByMoreThanFivePercentFailsClosed | restored, suite green |  |
| `SecureRectangles` | lane cap removed | RectangleTests.testOverflowIsPerSurfaceAndAnUnrelatedReleaseDoesNotUnOverflowOthers; RectangleTests.testPageStartMarksMainUnknownAndDropsNonMainLanesAndOverflow | restored, suite green |  |
| `BugseeWrapperBridge` | lifecycle drain not triggered by listener | PluginTests.testLifecycleBuffersUntilAJsListenerAttachesThenDrainsInOrder | restored, suite green |  |
| `BugseeWrapperBridge` | lifecycle emitted with no JS listener | PluginTests.testLifecycleBuffersUntilAJsListenerAttachesThenDrainsInOrder | restored, suite green |  |
| `BugseeWrapperBridge` | reject loses the code | PluginTests.testIntegralNumbersArriveAsEitherIntOrDouble; PluginTests.testRejectsCarryTheStableCodeOnlyAndNothingElse | restored, suite green |  |
| `BugseeWrapperBridge` | empty listener set counts as listening | PluginTests.testListenerRegistryTracksCallbackIdsSoADuplicateOrUnknownRemovalCannotOverDecrement | restored, suite green |  |
| `BugseeWrapperBridge` | removeAllListeners ignored | PluginTests.testListenerRegistryTracksCallbackIdsSoADuplicateOrUnknownRemovalCannotOverDecrement | restored, suite green |  |
| `BugseeWrapperBridge` | fractional ints accepted | PluginTests.testIntegralNumbersArriveAsEitherIntOrDouble | restored, suite green |  |
| `BugseeWrapperBridge` | getStatus not registered with Capacitor | PluginTests.testPluginNameAndMethodsMatchTheBridgeContract | restored, suite green |  |
| `BugseeWrapperBridge` | early registration not performed on load | PluginTests.testRealPluginLoadRegistersTheConstantsAtLoadBeforeLaunch | restored, suite green |  |
| `BugseeWrapperBridge` | data requests emitted with no listener | PluginTests.testDataRequestWithoutAJsListenerIsAnsweredNilAtOnce | restored, suite green |  |
| `BugseeWrapperBridge` | pageChanged emitted with no listener | MutationSurvivorsTests.testPageChangedIsOnlyHandedToCapacitorWhenAJsListenerExists | restored; new test green on real code | SURVIVED then fixed. survived the existing suite; killed by the added test |
| `BugseeWrapperBridge` | wrapperReady never resolves | PluginTests.testWrapperReadyResolvesAndDoesNothingOnIos | restored, suite green |  |
| `WrapperAdapter` | before-report handler never completes | IdentityTests.testReportHandlersAlwaysCompleteExactlyOnce | restored, suite green |  |
| `WrapperAdapter` | after-report handler never completes | IdentityTests.testReportHandlersAlwaysCompleteExactlyOnce | restored, suite green |  |

## Surviving mutants and the tests added

Each survivor was a real gap: a mutation of production code that no existing test caught. The tests are test-only, use the real unit
(no mock of the unit under test), and were each watched failing against the mutation and passing against the real code.

New test files:

- `next/tests/mutation-survivors.test.ts` (14 tests, TypeScript)
- `next/packages/plugin/android/harness/tests/java/com/bugsee/capacitor/MutationSurvivorsTest.java` (19 tests, Java)
- `next/packages/plugin/ios/harness/Tests/BugseePluginTests/MutationSurvivorsTests.swift` (9 tests, Swift)

Themes of the gaps that were closed:

- Teardown and start/stop races in `runtime.ts` (stop during the identity refine, channel disposal on stop, the startup hold declaring `main`,
  the diagnostic sink wired to the registry).
- Fail-closed edges of the secure-rectangle registry (late failures after dispose, an invalidation racing an older send's failure).
- Bounded work: the 64-item flush chunk of the channel, the over-cap rectangle collapse on iOS, the lane cap constants, the broker deadline.
- Input validation that fell between layers (a five-number rectangle, a source outside the byte range, a zero network timestamp,
  non-finite numbers, non-string JSON fields, a null context entry, an immutable identity context).
- Hub and glue lifecycle (clearing a different emitter, re-attaching a replaced emitter, destroying the glue, rejecting `channelNow` without a channel,
  live lifecycle events never overtaking buffered ones, `pageChanged` handed to Capacitor only when a JS listener exists).
- Parity: every Java option allow-list entry must match the TypeScript registry in type and enum names (an enum constant had no parity check).
- Scanner (`raw-messages.mjs`): a newline inside a string literal is a lex error; "nothing scanned" is reported on stderr.
- Diagnostics: `errorClass` refuses non-identifier constructor names; `diag` formatting; the `core` barrel exports.

Survivors that could not be killed are marked EQUIVALENT in the tables with the reason: an equivalent mutant (the code path is redundant
or the effect cannot be observed), or behaviour the harness cannot reach (real SDK launch, `Looper`, `android.util.Log`, a real Capacitor
bridge on the JVM, 2^31 iOS buffer versions).

## Findings (suspected issues, no production code changed)

Items 1 and 2 are historical: #75 removed the required-key check, and #80 put the four leak options on the Android allow-list (contract A50).

1. `android/src/main/java/com/bugsee/capacitor/LaunchOptions.java` line 65: the branch that rejects a null required option is unreachable,
   because the earlier required-key check already returns null for a null required option. Dead code, no behaviour impact.
2. The TypeScript option registry (`src/privacy/generated/options.json`) knows five Android keys that are absent from
   `GeneratedOptions.java` (`capture.webview.domain-allowlist`, `detect.memory_leaks`, `detect.memory_leaks.deep_sample_rate`,
   `detect.memory_leaks.mode`, `detect.thread_leaks`). `LaunchOptions.parse` silently ignores unknown keys, so these would be accepted in
   TypeScript and dropped on Android without an error. Intentional or not is a product question; the new parity test only checks Java entries
   against the registry, not the reverse.
3. `ios/Sources/BugseePlugin/SecureRectangles.swift` line 253: the buffer version wrap (`Int32.max` to 1) has no seam to test it (Android exposes
   `nextVersion`). Not a bug, a testability gap.

## What this does not prove

- This is retroactive evidence: it shows each test suite fails when selected behaviour is removed, not that the tests were written before the code.
- Only the mutations listed were tried. A suite that kills these mutants can still miss others (no full mutation-score run, no coverage analysis).
- Device behaviour: real layout, window moves, display changes, `Looper`, WebView rendering, real Capacitor bridge, real `Bugsee.launch` and
  `Bugsee.stop` are not exercised. `RealDriver` (iOS) and the Android `BugseeWrapperBridge` / `AndroidUiThread` / early init provider are only
  covered structurally.
- Timing on CI: tests that rely on timers (deadlines, throttles) were run on a quiet local machine and simulator; flakiness under CI load
  is not measured.
- Mutations were selected by hand to be plausible behaviour regressions; "killed" means at least one test failed, not that the failure message
  is the best one. Only the first two failing test names are shown.
- Equivalent-mutant judgements were made by reading the code; a few could hide an observable difference.
