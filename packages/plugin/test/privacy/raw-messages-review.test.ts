// The reviewer's scratch snippet classes (round 3), kept as fixtures: `true` must be flagged, `false` must NOT be (false positives).
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs tool without type declarations
import { scanText } from '../../../../tools/privacy/raw-messages.mjs';

const T = true;
const F = false;
const CASES: [string, string, boolean, string][] = [
 // previous misses
 ['kotlin', 'runCatching { x() }.onFailure { call.reject(it.message) }', T, 'prev it.message'],
 ['kotlin', 'runCatching { x() }.onFailure { call.reject("$it") }', T, 'prev $it'],
 ['kotlin', 'result.exceptionOrNull()?.let { call.reject(it.toString()) }', T, 'prev it toString'],
 ['swift', 'session.dataTask(with: u) { data, resp, err2 in call.reject("\\(err2!)") }', T, 'prev closure err2'],
 ['swift', 'session.dataTask(with: u) { data, resp, failure in if let f = failure { call.reject("\\(f)") } }', T, 'prev if-let'],
 ['swift', 'result.mapError { call.reject("\\($0)") }', T, 'prev $0'],
 ['swift', 'switch r { case .failure(let failure): call.reject("\\(failure)") default: break }', T, 'prev .failure(let)'],
 ['swift', 'if case let .failure(boom) = r { call.reject("\\(boom)") }', T, 'prev if case let'],
 ['swift', 'do { try x() } catch MyError.bad(let detail) { call.reject(detail) }', T, 'prev pattern payload'],
 ['ts', 'p.then(ok, (oops) => reject(String(oops)))', T, 'prev then 2nd'],
 ['ts', 'try { x() } catch (oops) { const { message } = oops as Error; reject(message) }', T, 'prev destructure'],
 ['ts', 'try { x() } catch ({ message }) { reject(message) }', T, 'prev catch destructure'],
 ['ts', 'try { x() } catch (oops) { let z: unknown; z = oops; reject(String(z)) }', T, 'prev reassign'],
 // NEW hostile
 ['kotlin', 'runCatching { x() }.fold(onSuccess = { call.resolve() }, onFailure = { call.reject("$it") })', T, 'fold named onFailure ='],
 ['kotlin', 'val v = runCatching { x() }.getOrElse { call.reject("$it"); return }', T, 'getOrElse it'],
 ['kotlin', 'val h = CoroutineExceptionHandler { _, t -> Log.e(TAG, "boom $t") }', T, 'CEH _, t'],
 ['kotlin', 'task.addOnFailureListener { ex2 -> call.reject("x: $ex2") }', T, 'listener named param'],
 ['kotlin', 'task.addOnCompleteListener { if (!it.isSuccessful) call.reject("${it.exception}") }', T, 'it.exception'],
 ['kotlin', 'flow.catch { cause2 -> emit("$cause2") }', T, 'flow.catch named'],
 ['kotlin', 'try { x() } catch (t: Throwable) { val msg = t.cause; call.reject("$msg") }', T, 'cause into val'],
 ['kotlin', 'try { x() } catch (t: Throwable) { call.reject(t.cause.toString()) }', T, 'cause toString'],
 ['kotlin', 'try { x() } catch (t: Throwable) { call.reject(buildString { append(t) }) }', T, 'buildString append'],
 ['kotlin', 'try { x() } catch (t: Throwable) { call.reject(listOf(t).joinToString()) }', T, 'joinToString'],
 ['kotlin', 'try { x() } catch (t: Throwable) { call.reject("%s".format(t)) }', T, 'format ext'],
 ['java', 'try { x(); } catch (Exception boom) { call.reject(boom.getCause().getLocalizedMessage()); }', T, 'cause loc msg'],
 ['java', 'future.exceptionally(t -> { call.reject("x" + t); return null; });', T, 'exceptionally lambda t'],
 ['java', 'future.whenComplete((r, thr) -> { if (thr != null) call.reject(String.valueOf(thr)); });', T, 'whenComplete thr'],
 ['java', 'task.addOnFailureListener(f -> call.reject(f.toString()));', T, 'java listener f'],
 ['java', 'catch (Exception boom) { JSObject o = new JSObject(); o.put("d", boom); call.reject("x", "c", null, o); }', T, 'put raw'],
 ['java', 'catch (Exception boom) { call.reject(Arrays.toString(boom.getStackTrace())); }', T, 'getStackTrace'],
 ['java', 'catch (Exception boom) { Throwable c = boom.getCause(); call.reject("" + c); }', T, 'typed cause var'],
 ['java', 'catch (Exception boom) { call.reject(boom.getClass().getSimpleName() + boom); }', T, 'class + raw'],
 ['swift', 'publisher.sink(receiveCompletion: { if case .failure(let x) = $0 { call.reject("\\(x)") } }, receiveValue: { _ in })', T, 'sink receiveCompletion label'],
 ['swift', 'task.resume(); api.load { result in if case .failure(let why) = result { call.reject("\\(why)") } }', T, 'case .failure no let prefix'],
 ['swift', 'api.load { res in switch res { case let .failure(why): call.reject("\\(why)") case .success: break } }', T, 'case let .failure(why)'],
 ['swift', 'do { try x() } catch { call.reject(String(describing: error).prefix(10).description) }', T, 'describing prefix'],
 ['swift', 'do { try x() } catch { let ns = error as NSError; call.reject(ns.userInfo.description) }', T, 'as NSError alias'],
 ['swift', 'do { try x() } catch { call.reject("\\((error as NSError).userInfo)") }', T, 'userInfo interp'],
 ['swift', 'do { try x() } catch { call.reject(error.localizedDescription) }', T, 'locdesc'],
 ['swift', 'do { try x() } catch { os_log("%{public}@", String(describing: error)) }', T, 'os_log'],
 ['swift', 'do { try x() } catch { logger.error("\\(error, privacy: .public)") }', T, 'Logger privacy'],
 ['swift', 'do { try x() } catch { call.reject(["e": "\\(error)"].description) }', T, 'dict interp'],
 ['swift', 'loader.load(completionHandler: { obj, why in if let why = why { call.reject("\\(why)") } })', T, 'completionHandler label closure'],
 ['objc', '[x loadWithCompletion:^(id obj, NSError *why) { [call reject:why.localizedDescription]; }];', T, 'objc block param'],
 ['objc', '[x loadWithCompletion:^(id obj, NSError *why) { NSLog(@"%@", why); }];', T, 'objc block NSLog'],
 ['objc', '@catch (NSException *boom) { [call reject:[boom.userInfo description]]; }', T, 'exception userInfo'],
 ['objc', 'NSError *why = nil; [call reject:[why.userInfo objectForKey:NSLocalizedDescriptionKey]];', T, 'objectForKey'],
 ['objc', 'NSError *why = nil; NSString *m = [NSString stringWithFormat:@"%@", why.userInfo]; [call reject:m];', T, 'format userInfo'],
 ['objc', 'NSError *why = nil; [call reject:[@"x" stringByAppendingString:why.description]];', T, 'stringByAppending'],
 ['ts', 'try { x() } catch (oops) { reject(`${(oops as any)?.cause}`) }', T, 'cause template'],
 ['ts', 'window.addEventListener("error", (ev) => console.log(ev.message))', T, 'error event'],
 ['ts', 'window.onerror = (msg) => console.log(msg)', T, 'onerror msg'],
 ['ts', 'p.catch(function (why) { console.warn(why) })', T, 'catch function why'],
 ['ts', 'try { x() } catch (oops) { reject(new Error("x", { cause: oops })) }', T, 'Error cause option'],
 ['ts', 'try { x() } catch (oops) { const s = [oops].join(","); reject(s) }', T, 'join'],
 ['ts', 'try { x() } catch (oops) { reject(`${oops}`.slice(0, 10)) }', T, 'template slice'],
 ['ts', 'const res = await p.catch((r) => r); console.log(res)', T, 'catch returning reason'],
 ['ts', 'Promise.allSettled(ps).then((rs) => rs.forEach((r) => r.status === "rejected" && console.log(r.reason)))', T, 'allSettled reason'],
 // FALSE POSITIVE candidates
 ['kotlin', 'val failed = items.count { !it.ok }; Log.d(TAG, "failed $failed")', F, 'failed count'],
 ['kotlin', 'list.fold(0) { acc -> acc + 1 }.also { Log.d(TAG, "n=$it") }', F, 'fold acc then also it'],
 ['kotlin', 'items.forEach { Log.d(TAG, "item $it") }', F, 'forEach it'],
 ['kotlin', 'val r = list.map { it.toString() }', F, 'map it.toString'],
 ['swift', 'let failed = 3; print(failed)', F, 'failed int'],
 ['swift', 'names.forEach { print($0) }', F, '$0 in forEach'],
 ['swift', 'api.load(completion: { print("loaded \\($0.count)") })', F, 'completion success $0'],
 ['swift', 'var problem = "none"; print(problem)', F, 'problem string'],
 ['java', 'int fault = 0; Log.d(TAG, "fault " + fault);', F, 'fault int'],
 ['ts', 'const failed = results.filter(r => !r.ok).length; console.log(failed)', F, 'failed number'],
 ['ts', 'x = oops ? 1 : 2', F, 'ternary'],
 ['ts', 'const r = { error: false }; reject(r.error ? "a" : "b")', F, 'r.error member'],
 ['objc', 'BOOL failed = NO; NSLog(@"%d", failed);', F, 'objc failed BOOL'],
];

describe('reviewer snippet classes (round 3)', () => {
  it.each(CASES)('%s: %s -> flagged=%s (%s)', (lang, src, want) => {
    const found = (scanText(src, lang, 'fixture') as unknown[]).length > 0;
    expect(found).toBe(want);
  });
});

// Additional round-3 fixtures: the other callback families, labelled closures, derived names, and false-positive guards.
const MORE: [string, string, boolean, string][] = [
  ['java', 'Thread.setDefaultUncaughtExceptionHandler((th, tt) -> Log.e(TAG, "x " + tt));', T, 'uncaught handler last param'],
  ['java', 'future.handle((r, ex2) -> { call.reject(String.valueOf(ex2)); return null; });', T, 'handle last param'],
  ['java', 'new Thread().setUncaughtExceptionHandler((a, b) -> call.reject("x" + b));', T, 'setUncaughtExceptionHandler'],
  ['kotlin', 'val v = flow.onErrorReturn { t2 -> call.reject("$t2") }', T, 'onErrorReturn named'],
  ['kotlin', 'obs.onErrorResume { call.reject("$it") }', T, 'onErrorResume it'],
  ['kotlin', 'try { x() } catch (t: Throwable) { val c = t.cause; val m = c; call.reject("$m") }', T, 'derived then aliased'],
  ['swift', 'api.load(receiveCompletion: { why in print("\\(why)") })', T, 'labelled closure named param'],
  ['swift', 'api.load(completionHandler: { _, why in NSLog("%@", why as NSError) })', T, 'labelled, underscore first'],
  ['ts', 'window.addEventListener("unhandledrejection", (ev) => console.log(ev.reason))', T, 'unhandledrejection'],
  ['ts', 'window.onerror = function (message, source) { console.log(message) }', T, 'onerror function'],
  ['ts', 'const out = await p.catch(why => why); log.error(out)', T, 'catch identity named'],
  ['ts', 'try { x() } catch (oops) { const s = [oops].toString(); reject(s) }', T, 'array toString'],
  ['kotlin', 'val failed = false; if (failed) println(failed)', F, 'failed no longer a name'],
  ['swift', 'let fault = 1; NSLog("%d", fault)', F, 'fault no longer a name'],
  ['kotlin', 'list.map { it.toString() }.forEach { log(it) }', F, 'it.toString outside error scopes and sinks'],
  ['swift', 'names.map { $0.count }.forEach { print($0.count) }', F, '$0 member access'],
  ['ts', 'reject(r.error ? "a" : "b")', F, 'member error'],
  ['ts', 'const m = ev.message; use(m)', F, 'message on a non-error name that is not conventional'],
];
describe('more round-3 fixtures', () => {
  it.each(MORE)('%s: %s -> flagged=%s (%s)', (lang, src, want) => {
    expect((scanText(src, lang, 'fixture') as unknown[]).length > 0).toBe(want);
  });
});

// Round 4 fixtures.
const R4: [string, string, boolean, string][] = [
  ['kotlin', 'job.invokeOnCompletion { call.reject("$it") }', T, 'invokeOnCompletion it'],
  ['kotlin', 'job.invokeOnCompletion { cause -> if (cause != null) Log.e(TAG, "x", cause) }', T, 'invokeOnCompletion named'],
  ['java', 'task.addOnCompleteListener(t -> { if (!t.isSuccessful()) call.reject(String.valueOf(t.getException())); });', T, 'Tasks getException()'],
  ['java', 'Log.e(TAG, "x " + task.getException());', T, 'getException concat in a Log call'],
  ['java', 'call.reject("x", task.getException().getCause());', T, 'getCause passed'],
  ['kotlin', 'if (!task.isSuccessful) call.reject("${task.exception}")', T, 'kotlin task.exception'],
  ['objc', 'NSError *why = nil; NSString *m = why.userInfo[NSLocalizedDescriptionKey]; [call reject:m];', T, 'objc derived NSString from userInfo'],
  ['objc', 'NSError *why = nil; id v = [why.userInfo objectForKey:@"k"]; NSLog(@"%@", v);', T, 'objc derived id'],
  ['objc', 'NSError *why = nil; NSInteger c = why.code; NSLog(@"%ld", (long)c);', F, 'objc code is fine'],
  ['swift', 'api.load(completion: { result in log("x" + result) })', F, 'generic completion param concatenated (only sink-call passes count)'],
  ['swift', 'api.load(completionHandler: { _, resp in use(resp) })', F, 'generic completionHandler param unused by sinks'],
  ['swift', 'api.load(completionHandler: { _, why in print(why) })', T, 'generic completionHandler param passed to a sink'],
  ['swift', 'publisher.sink(receiveCompletion: { c in log("x" + c) }, receiveValue: { _ in })', T, 'receiveCompletion is a specific error callback: concat counts'],
];
describe('round 4 fixtures', () => {
  it.each(R4)('%s: %s -> flagged=%s (%s)', (lang, src, want) => {
    expect((scanText(src, lang, 'fixture') as unknown[]).length > 0).toBe(want);
  });
});

// Round 5 fixtures.
const R5: [string, string, boolean, string][] = [
  ['ts', 'p.catch(console.error)', T, 'catch(console.error)'],
  ['ts', 'p.catch(console.error.bind(console))', T, 'catch(console.error.bind)'],
  ['ts', 'p.then(ok, reject)', T, 'then(ok, reject)'],
  ['ts', 'p.catch(reject)', T, 'catch(reject)'],
  ['ts', 'p.catch(logger.warn)', T, 'catch(logger.warn)'],
  ['ts', 'p.then(reject)', F, 'then(reject): reject is the SUCCESS handler here'],
  ['ts', 'p.then(ok, () => reject({ code: "bugsee.x.failed" }))', F, 'then with an operation-only handler'],
  ['ts', 'p.catch(handleError)', F, 'catch(own handler) is not a known sink'],
  ['swift', 'do { try x() } catch { call.reject((error as CustomStringConvertible).description) }', T, 'cast then description'],
  ['swift', 'do { try x() } catch { let m = (error as NSError).userInfo; log(m) }', T, 'cast then userInfo'],
  ['swift', 'do { try x() } catch { call.reject(String((error as NSError).code)) }', F, 'code after a cast is fine'],
  ['swift', 'do { try x() } catch { print("\\((error as NSError).code)") }', F, 'code after a cast in an interpolation'],
  ['swift', 'do { try x() } catch { print((error as NSError).domain) }', F, 'domain after a cast'],
  ['objc', 'NSError *e4 = nil; [call reject:@"x" code:(long)e4.code];', F, 'objc (long)e4.code in reject:code:'],
  ['objc', 'NSError *e4 = nil; [call reject:@"x" code:[NSString stringWithFormat:@"%ld", (long)e4.code]];', F, 'objc code through stringWithFormat'],
];
describe('round 5 fixtures', () => {
  it.each(R5)('%s: %s -> flagged=%s (%s)', (lang, src, want) => {
    expect((scanText(src, lang, 'fixture') as unknown[]).length > 0).toBe(want);
  });
});
