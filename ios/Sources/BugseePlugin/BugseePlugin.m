#import "BugseePlugin.h"
#import "BugseePluginVersion.h"
#import "Bugsee/Bugsee.h"

@implementation BugseePlugin

/**
 * TEMPORARY translator: maps the canonical 7.x option keys
 * (`com.bugsee.option.*`) the JS layer emits onto the iOS Bugsee 6.x
 * SDK's legacy keys. Unknown keys are passed through unchanged so
 * iOS-only options that have no 7.x form yet (BugseeKillDetectionKey,
 * MonitorBluetoothStatus, MonitorDiskSpace, CaptureAVPlayer) keep
 * working. Keys with no 6.x equivalent (e.g. CaptureVideoMode,
 * DetectAndReportHang, ReportingTriggerByNotification) are dropped.
 *
 * @note DELETE this translator and the `legacyKeyForV7Key()` table
 * once the iOS Bugsee SDK reaches 7.x parity. The Capacitor wrapper
 * will then emit 7.x keys directly to both platforms.
 */
+ (NSString * _Nullable)legacyKeyForV7Key:(NSString *)v7Key {
    static NSDictionary<NSString *, NSString *> *kMap;
    static NSDictionary<NSString *, NSNull *> *kDropAndroidOnly;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        kMap = @{
            // Capture
            @"com.bugsee.option.capture.logs":               @"CaptureLogs",
            @"com.bugsee.option.capture.network":            @"MonitorNetwork",
            @"com.bugsee.option.capture.network.body-size-limit":  @"bodySizeLimit",
            @"com.bugsee.option.capture.network.ignore-webview":   @"IgnoreWebViewNetwork",
            @"com.bugsee.option.capture.screenshot":         @"ScreenshotEnabled",
            @"com.bugsee.option.capture.video":              @"VideoEnabled",
            @"com.bugsee.option.capture.video.frame-rate":   @"FrameRate",
            @"com.bugsee.option.capture.video.scale":        @"VideoScale",

            // Config
            @"com.bugsee.option.config.duration":            @"MaxRecordingTime",
            @"com.bugsee.option.config.wifi-only-upload":    @"WifiOnlyUpload",

            // Detection
            @"com.bugsee.option.detect.crash":               @"CrashReport",

            // Reporting defaults
            @"com.bugsee.option.reporting.defaults.bug-priority":   @"BugseeDefaultBugPriority",
            @"com.bugsee.option.reporting.defaults.crash-priority": @"BugseeDefaultCrashPriority",

            // Reporting triggers
            @"com.bugsee.option.reporting.triggers.shake":        @"ShakeToReport",
            @"com.bugsee.option.reporting.triggers.screenshot":   @"ScreenshotToReport",

            // Reporting UI
            @"com.bugsee.option.reporting.ui.summary-required":           @"ReportSummaryRequired",
            @"com.bugsee.option.reporting.ui.description-required":       @"ReportDescriptionRequired",
            @"com.bugsee.option.reporting.ui.email-required":             @"ReportEmailRequired",
            @"com.bugsee.option.reporting.ui.priority-selector-enabled":  @"BugseeReportPrioritySelector",
        };

        // Android-only 7.x keys with no iOS 6.x form — drop, do not pass through.
        kDropAndroidOnly = @{
            @"com.bugsee.option.capture.video.mode":              [NSNull null],
            @"com.bugsee.option.capture.video.quality":           [NSNull null],
            @"com.bugsee.option.capture.view-hierarchy":          [NSNull null],
            @"com.bugsee.option.detect.hang":                     [NSNull null],
            @"com.bugsee.option.reporting.triggers.notification-bar": [NSNull null],
        };
    });

    if (kDropAndroidOnly[v7Key]) {
        return nil; // explicit drop
    }

    NSString *legacy = kMap[v7Key];
    if (legacy) {
        return legacy;
    }

    // Unknown key — pass through. Covers iOS-only options still using
    // their 6.x names (BugseeKillDetectionKey, MonitorBluetoothStatus,
    // MonitorDiskSpace, CaptureAVPlayer) and any custom options the
    // caller set via setCustomOption().
    return v7Key;
}

- (NSMutableDictionary*)parseOptions:(NSDictionary* _Nullable)options {
    NSMutableDictionary *result = [NSMutableDictionary new];

    if (options) {
        for (NSString *key in options) {
            NSString *legacyKey = [BugseePlugin legacyKeyForV7Key:key];
            if (legacyKey) {
                result[legacyKey] = options[key];
            }
        }
    }

    [result setObject:@{
        @"type": @"capacitor",
        @"version": BUGSEE_PLUGIN_VERSION,
        @"build": BUGSEE_PLUGIN_BUILD,
    } forKey:@"wrapper_info"];

    return result;
}

#pragma mark - Lifecycle

- (void)launch:(CAPPluginCall*)call {
    NSString *appToken = [call getString:@"token"];

    if (!appToken || [appToken length] == 0) {
        [call reject:@"Application token is missing!"];
        return;
    }

    NSDictionary *rawOptions = [call getObject:@"options"];
    NSMutableDictionary *options = [self parseOptions:rawOptions];

    Bugsee *instance = [Bugsee launchWithToken:appToken andOptions:options];

    if (instance) {
        [call resolve];
    } else {
        [call reject:@"Error initializing Bugsee SDK!"];
    }
}

- (void)relaunch:(CAPPluginCall*)call {
    NSDictionary *rawOptions = [call getObject:@"options"];
    NSMutableDictionary *options = [self parseOptions:rawOptions];

    [Bugsee relaunchWithDictionaryOptions:options];

    [call resolve];
}

- (void)stop:(CAPPluginCall*)call {
    [Bugsee stop:^{
        [call resolve];
    }];
}

- (void)startBlackout:(CAPPluginCall*)call {
    // iOS Bugsee 6.x: blackout is exposed as `pause`/`resume`. Same
    // semantics — video and touches are blanked, logs/events keep
    // flowing. Replace with `[Bugsee startBlackout]` when iOS 7.x ships.
    [Bugsee pause];
    [call resolve];
}

- (void)endBlackout:(CAPPluginCall*)call {
    // See startBlackout: above.
    [Bugsee resume];
    [call resolve];
}

- (void)getLaunched:(CAPPluginCall*)call {
    // iOS Bugsee 6.x exposes the launched state as `+[Bugsee launched]`.
    // Replace with `[Bugsee getLaunched]` when iOS 7.x ships.
    BOOL launched = [Bugsee launched];
    [call resolve:@{ @"launched": @(launched) }];
}

#pragma mark - Reporting

- (void)upload:(CAPPluginCall*)call {
    NSString *summary = [call getString:@"summary" defaultValue:@""];
    NSString *description = [call getString:@"description" defaultValue:@""];
    NSNumber *severityNum = [call getNumber:@"severity"];

    if (!severityNum) {
        [call reject:@"upload: missing parameters!"];
        return;
    }

    [Bugsee uploadWithSummary:summary
                  description:description
                     severity:[severityNum intValue]];

    [call resolve];
}

- (void)showReportDialog:(CAPPluginCall*)call {
    NSString *summary = [call getString:@"summary"];
    NSString *description = [call getString:@"description"];
    NSNumber *severityNum = [call getNumber:@"severity"];

    if (severityNum) {
        [Bugsee showReportControllerWithSummary:(summary ?: @"")
                                    description:(description ?: @"")
                                       severity:[severityNum intValue]];
    } else {
        [Bugsee showReportController];
    }

    [call resolve];
}

- (void)showFeedbackUI:(CAPPluginCall*)call {
    [Bugsee showFeedbackController];
    [call resolve];
}

- (void)setDefaultFeedbackGreeting:(CAPPluginCall*)call {
    NSString *message = [call getString:@"message"];

    if (!message) {
        [call reject:@"setDefaultFeedbackGreeting: missing parameters!"];
        return;
    }

    [Bugsee setDefaultFeedbackGreeting:message];
    [call resolve];
}

#pragma mark - Events / traces / logs

- (void)event:(CAPPluginCall*)call {
    NSString *name = [call getString:@"name"];

    if (!name || [name length] == 0) {
        [call reject:@"registerEvent: missing parameters!"];
        return;
    }

    NSDictionary *params = [call getObject:@"params"];

    if (params) {
        [Bugsee registerEvent:name withParams:params];
    } else {
        [Bugsee registerEvent:name];
    }

    [call resolve];
}

- (void)trace:(CAPPluginCall*)call {
    NSString *name = [call getString:@"name"];

    if (!name || [name length] == 0) {
        [call reject:@"traceKey: missing parameters!"];
        return;
    }

    // Trace value can be any JSON-compatible primitive or object;
    // CAPPluginCall stores it as id under -options, so reach in
    // generically rather than forcing a string.
    id value = [call.options objectForKey:@"value"];

    [Bugsee traceKey:name withValue:value];
    [call resolve];
}

- (void)log:(CAPPluginCall*)call {
    NSString *message = [call getString:@"message"];

    if (!message) {
        [call reject:@"log: missing parameters!"];
        return;
    }

    NSNumber *levelNum = [call getNumber:@"level"];
    NSNumber *timestampNum = [call getNumber:@"timestamp"];

    if (levelNum) {
        BugseeLogLevel level = (BugseeLogLevel)[levelNum intValue];

        if (timestampNum) {
            [Bugsee log:message level:level timestamp:[timestampNum longLongValue]];
        } else {
            [Bugsee log:message level:level];
        }
    } else {
        [Bugsee log:message];
    }

    [call resolve];
}

- (void)logNetworkEvent:(CAPPluginCall*)call {
    NSString *eventJson = [call getString:@"event"];

    if (!eventJson) {
        [call resolve];
        return;
    }

    NSData *jsonData = [eventJson dataUsingEncoding:NSUTF8StringEncoding];
    NSError *error = nil;
    NSDictionary *parsedJson = [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:&error];

    if (error || ![parsedJson isKindOfClass:[NSDictionary class]]) {
        // Invalid JSON — silently drop, same as legacy.
        [call resolve];
        return;
    }

    NSTimeInterval timestamp = [parsedJson[@"timestamp"] doubleValue];
    if (!timestamp) {
        timestamp = ((CFAbsoluteTimeGetCurrent() + NSTimeIntervalSince1970) * 1000);
    }

    BugseeNetworkType net_type = BugseeNetwork;
    if ([@"websocket" isEqualToString:parsedJson[@"net_type"]]) {
        net_type = BugseeWebSocket;
    }

    BugseeNetworkEvent *bugseeNetEvent = [BugseeNetworkEvent new];
    bugseeNetEvent.timestamp = timestamp;
    bugseeNetEvent.type = net_type;
    bugseeNetEvent.ID = parsedJson[@"id"];
    bugseeNetEvent.bugseeNetworkEventType = parsedJson[@"type"];
    bugseeNetEvent.method = parsedJson[@"method"];
    bugseeNetEvent.url = parsedJson[@"url"];
    bugseeNetEvent.dataSize = [parsedJson[@"size"] longLongValue];
    bugseeNetEvent.headers = parsedJson[@"headers"];
    bugseeNetEvent.noBodyReason = parsedJson[@"no_body_reason"];
    bugseeNetEvent.redirectedFromURL = parsedJson[@"redirected_from"];
    bugseeNetEvent.responseCode = [parsedJson[@"status"] integerValue];
    bugseeNetEvent.override = [parsedJson[@"override"] boolValue];

    NSString *bodyStr = parsedJson[@"body"];
    if (bodyStr) {
        bugseeNetEvent.body = [bodyStr dataUsingEncoding:NSUTF8StringEncoding];
    }

    id errObj = parsedJson[@"error"];
    if (errObj) {
        if ([errObj isKindOfClass:[NSDictionary class]]) {
            bugseeNetEvent.error = errObj;
        } else if ([errObj isKindOfClass:[NSString class]]) {
            bugseeNetEvent.error = @{ @"error": errObj };
        }
    }

    [Bugsee registerNetworkEvent:bugseeNetEvent];
    [call resolve];
}

- (void)logException:(CAPPluginCall*)call {
    NSString *exceptionJson = [call getString:@"exception"];

    if (!exceptionJson) {
        [call reject:@"logException: missing parameters!"];
        return;
    }

    BOOL isHandled = [call getBool:@"isHandled" defaultValue:NO];

    // The "ReactNativeWebException" name is a Bugsee-recognised symbolication
    // marker for JS-runtime exceptions wrapped through a hybrid bridge —
    // kept verbatim from the Cordova plugin so the backend dedup logic
    // and stack-frame parser still match.
    if (isHandled) {
        [Bugsee logException:@"ReactNativeWebException"
                      reason:exceptionJson
                  completion:^{
            [call resolve];
        }];
    } else {
        [Bugsee logUnhandledException:@"ReactNativeWebException"
                                reason:exceptionJson
                            completion:^{
            [call resolve];
        }];
    }
}

#pragma mark - Attributes

- (void)setAttribute:(CAPPluginCall*)call {
    NSString *name = [call getString:@"name"];

    if (!name || [name length] == 0) {
        [call reject:@"setAttribute: missing parameters!"];
        return;
    }

    // TS side already JSON.stringify-s objects/arrays before sending, so the
    // runtime value is always a string for non-primitive payloads. Reach
    // through call.options to forward the raw id (string / number / bool)
    // unchanged, mirroring what the Cordova plugin did via `objectAtIndex:`.
    id value = [call.options objectForKey:@"value"];

    [Bugsee setAttribute:name withValue:value];
    [call resolve];
}

- (void)getAttribute:(CAPPluginCall*)call {
    NSString *name = [call getString:@"name"];

    if (!name || [name length] == 0) {
        [call reject:@"getAttribute: missing parameters!"];
        return;
    }

    NSString *value = [Bugsee getAttribute:name];
    [call resolve:@{ @"value": value ?: [NSNull null] }];
}

- (void)clearAttribute:(CAPPluginCall*)call {
    NSString *name = [call getString:@"name"];

    if (!name || [name length] == 0) {
        [call reject:@"clearAttribute: missing parameters!"];
        return;
    }

    [Bugsee clearAttribute:name];
    [call resolve];
}

- (void)clearAllAttributes:(CAPPluginCall*)call {
    [Bugsee clearAllAttributes];
    [call resolve];
}

#pragma mark - User identifier

// In iOS Bugsee 6.x the SDK exposes a dedicated email API. The 7.x
// generic UserIdentifier surface lands on top of it for now — the
// stored value is still passed through `[Bugsee setEmail:]`.
// Replace with `[Bugsee setUserIdentifier:]` when iOS 7.x ships.

- (void)setUserIdentifier:(CAPPluginCall*)call {
    NSString *userIdentifier = [call getString:@"userIdentifier"];

    if (!userIdentifier) {
        [call reject:@"setUserIdentifier: missing parameters!"];
        return;
    }

    [Bugsee setEmail:userIdentifier];
    [call resolve];
}

- (void)getUserIdentifier:(CAPPluginCall*)call {
    NSString *value = [Bugsee getEmail];
    [call resolve:@{ @"userIdentifier": value ?: [NSNull null] }];
}

- (void)clearUserIdentifier:(CAPPluginCall*)call {
    [Bugsee clearEmail];
    [call resolve];
}

#pragma mark - Secure rectangles

- (void)addSecureRect:(CAPPluginCall*)call {
    NSNumber *xNum = [call getNumber:@"x"];
    NSNumber *yNum = [call getNumber:@"y"];
    NSNumber *wNum = [call getNumber:@"width"];
    NSNumber *hNum = [call getNumber:@"height"];

    if (!xNum || !yNum || !wNum || !hNum) {
        [call reject:@"addSecureRect: invalid number of parameters!"];
        return;
    }

    CGRect rect = CGRectMake((CGFloat)[xNum integerValue],
                             (CGFloat)[yNum integerValue],
                             (CGFloat)[wNum integerValue],
                             (CGFloat)[hNum integerValue]);
    [Bugsee addSecureRect:rect];
    [call resolve];
}

- (void)removeSecureRect:(CAPPluginCall*)call {
    NSNumber *xNum = [call getNumber:@"x"];
    NSNumber *yNum = [call getNumber:@"y"];
    NSNumber *wNum = [call getNumber:@"width"];
    NSNumber *hNum = [call getNumber:@"height"];

    if (!xNum || !yNum || !wNum || !hNum) {
        [call reject:@"removeSecureRect: invalid number of parameters!"];
        return;
    }

    CGRect rect = CGRectMake((CGFloat)[xNum integerValue],
                             (CGFloat)[yNum integerValue],
                             (CGFloat)[wNum integerValue],
                             (CGFloat)[hNum integerValue]);
    [Bugsee removeSecureRect:rect];
    [call resolve];
}

- (void)getAllSecureRects:(CAPPluginCall*)call {
    NSArray *secureRects = [Bugsee getAllSecureRects];
    NSMutableArray *rects = [[NSMutableArray alloc] init];

    for (NSValue *rectValue in secureRects) {
        CGRect rect = [rectValue CGRectValue];
        NSArray *points = @[
            [NSNumber numberWithInteger:rect.origin.x],
            [NSNumber numberWithInteger:rect.origin.y],
            [NSNumber numberWithInteger:rect.size.width],
            [NSNumber numberWithInteger:rect.size.height],
        ];
        [rects addObject:points];
    }

    [call resolve:@{ @"rects": rects }];
}

- (void)removeAllSecureRects:(CAPPluginCall*)call {
    [Bugsee removeAllSecureRects];
    [call resolve];
}

#pragma mark - Misc

- (void)hideKeyboard:(CAPPluginCall*)call {
    BOOL hidden = [call getBool:@"hidden" defaultValue:NO];
    [Bugsee hideKeyboard:hidden];
    [call resolve];
}

- (void)captureViewHierarchy:(CAPPluginCall*)call {
    [Bugsee captureViewHierarchy];
    [call resolve];
}

- (void)getVersions:(CAPPluginCall*)call {
    NSBundle *bundle = [NSBundle mainBundle];
    NSString *version = [bundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    NSString *build = [bundle objectForInfoDictionaryKey:@"CFBundleVersion"];

    [call resolve:@{
        @"version": version ?: @"",
        @"build": build ?: @"",
    }];
}

@end

// Capacitor V6 plugin registration. All methods are surfaced as
// CAPPluginReturnPromise (caller awaits a Promise on the JS side).
CAP_PLUGIN(BugseePlugin, "Bugsee",
    CAP_PLUGIN_METHOD(launch, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(relaunch, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(stop, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(startBlackout, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(endBlackout, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(getLaunched, CAPPluginReturnPromise);

    CAP_PLUGIN_METHOD(upload, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(showReportDialog, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(showFeedbackUI, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(setDefaultFeedbackGreeting, CAPPluginReturnPromise);

    CAP_PLUGIN_METHOD(event, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(trace, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(log, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(logNetworkEvent, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(logException, CAPPluginReturnPromise);

    CAP_PLUGIN_METHOD(setAttribute, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(getAttribute, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(clearAttribute, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(clearAllAttributes, CAPPluginReturnPromise);

    CAP_PLUGIN_METHOD(setUserIdentifier, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(getUserIdentifier, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(clearUserIdentifier, CAPPluginReturnPromise);

    CAP_PLUGIN_METHOD(addSecureRect, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(removeSecureRect, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(getAllSecureRects, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(removeAllSecureRects, CAPPluginReturnPromise);

    CAP_PLUGIN_METHOD(hideKeyboard, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(captureViewHierarchy, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(getVersions, CAPPluginReturnPromise);
)
