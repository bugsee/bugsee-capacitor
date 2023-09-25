#import "BugseePlugin.h"
#import "BugseePluginVersion.h"
#import "Bugsee/Bugsee.h"


@implementation BugseePlugin

- (id)init {
    self = [super init];
    if (self) {
    }
    return self;
}

- (NSMutableDictionary*)parseOptions:(NSDictionary* _Nullable)options {
    NSMutableDictionary *result;

    if (options) {
        result = [NSMutableDictionary dictionaryWithDictionary:options];
    } else {
        result = [NSMutableDictionary new];
    }

    [result setObject:@{
                             @"type": @"CORDOVA",
                             @"version": BUGSEE_PLUGIN_VERSION,
                             @"build": BUGSEE_PLUGIN_BUILD,
                             } forKey:@"wrapper_info"];
    
    return result;
}

- (void)launch:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    Bugsee *instance = nil;
    NSString *appToken = [arguments objectAtIndex:0];
    NSMutableDictionary *options = [arguments count] > 1 ? [self parseOptions:[arguments objectAtIndex:1]] : nil;
    if ([arguments count] > 0) {
        instance = [Bugsee launchWithToken:appToken
                                andOptions:options];
        
        
        if (instance)
            pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
        else
            pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                             messageAsString:@"Error initializing Bugsee SDK!"];
        
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"Application token is missing!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)relaunch:(CDVInvokedUrlCommand*)command {
    NSArray* arguments = command.arguments;
    NSMutableDictionary *options = [self parseOptions:[arguments count] > 0 ? [arguments objectAtIndex:0] : nil];
    
    [Bugsee relaunchWithDictionaryOptions:options];

    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}
- (void)stop:(CDVInvokedUrlCommand*)command {
    [Bugsee stop:^{
        CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
        [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
    }];
}

- (void)showReportDialog:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 2) {
        [Bugsee showReportControllerWithSummary:[arguments objectAtIndex:0]
                                    description:[arguments objectAtIndex:1]
                                       severity:[[arguments objectAtIndex:2] intValue]];
    } else {
        [Bugsee showReportController];
    }
    
    pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)event:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 0) {
        if ([arguments count] > 1) {
            [Bugsee registerEvent:[arguments objectAtIndex:0]
                       withParams:[arguments objectAtIndex:1]];
        } else {
            [Bugsee registerEvent:[arguments objectAtIndex:0]];
        }
        
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"registerEvent: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)trace:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 1) {
        [Bugsee traceKey:[arguments objectAtIndex:0]
               withValue:[arguments objectAtIndex:1]];
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"traceKey: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)upload:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 2) {
        [Bugsee uploadWithSummary:[arguments objectAtIndex:0]
                      description:[arguments objectAtIndex:1]
                         severity:[[arguments objectAtIndex:2] intValue]];
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"upload: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)pause:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    
    [Bugsee pause];
    
    pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)resume:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    
    [Bugsee resume];
    
    pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)log:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    NSString *message;
    BugseeLogLevel level;
    
    
    pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    
    if ([arguments count] > 0) {
        message = [arguments objectAtIndex:0];
        
        if ([arguments count] > 1) {
            level = [[arguments objectAtIndex:1] intValue];
            if ([arguments count] > 2) {
                int64_t timestamp = [[arguments objectAtIndex:2] longLongValue];
                [Bugsee log:message level:level timestamp:timestamp];
            } else {
                [Bugsee log:message level:level];
            }
        } else {
            [Bugsee log:message];
        }
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"log: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)logNetworkEvent:(CDVInvokedUrlCommand*)command {
    NSArray* arguments = command.arguments;
    NSString* eventJson = [arguments objectAtIndex:0];

    NSData *jsonData = [eventJson dataUsingEncoding:NSUTF8StringEncoding];
    NSError *error = nil;
    
    NSDictionary *parsedJson = [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:&error];
    
    if (error) {
        // Invalid JSON?
        return;
    }
    
    NSTimeInterval timestamp;
    BugseeNetworkType net_type = BugseeNetwork;
    // BOOL isFiltered = [parsedJson[@"isFiltered"] boolValue];

    timestamp = [parsedJson[@"timestamp"] doubleValue];

    if (!timestamp) {
        timestamp = ((CFAbsoluteTimeGetCurrent() + NSTimeIntervalSince1970) * 1000);
    }
    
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
    if (bodyStr) bugseeNetEvent.body = [bodyStr dataUsingEncoding:NSUTF8StringEncoding];
    
    id errObj = parsedJson[@"error"];

    if (errObj) {
        if ([errObj isKindOfClass:[NSDictionary class]]) {
            bugseeNetEvent.error = errObj;
        } else if ([errObj isKindOfClass:[NSString class]]) {
            id keys[] = { @"error" };
            id values[] = { errObj };
            bugseeNetEvent.error = [NSDictionary dictionaryWithObjects:values forKeys:keys count:1];
        }
    }

    [Bugsee registerNetworkEvent:bugseeNetEvent];

    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)showFeedbackUI:(CDVInvokedUrlCommand*)command {
    [Bugsee showFeedbackController];
    
    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)setDefaultFeedbackGreeting:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult;
    NSArray* arguments = command.arguments;
    NSString* message;
    
    if ([arguments count] > 0) {
        message = [arguments objectAtIndex:0];
        
        [Bugsee setDefaultFeedbackGreeting:message];
        
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"setDefaultFeedbackGreeting: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)setAttribute:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 1) {
        NSString* name = [arguments objectAtIndex:0];
        NSData* value = [arguments objectAtIndex:1];
        
        [Bugsee setAttribute:name withValue:value];
        
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"setAttribute: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)getAttribute:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 0) {
        NSString* name = [arguments objectAtIndex:0];

        NSString* value = [Bugsee getAttribute:name];
        
        // TODO: do we need to cast NSData here?
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK messageAsString:value];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"getAttribute: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)clearAttribute:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 0) {
        NSString *name = [arguments objectAtIndex:0];
        
        [Bugsee clearAttribute:name];
        
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"setAttribute: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)clearAllAttributes:(CDVInvokedUrlCommand*)command {
    [Bugsee clearAllAttributes];
    
    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)setEmail:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 0) {
        NSString* email = [arguments objectAtIndex:0];
        
        [Bugsee setEmail:email];
        
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"setEmail: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)getEmail:(CDVInvokedUrlCommand*)command {
    NSString* email = [Bugsee getEmail];
    
    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK messageAsString:email];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)clearEmail:(CDVInvokedUrlCommand*)command {
    [Bugsee clearEmail];

    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)logException:(CDVInvokedUrlCommand*)command {
    NSArray* arguments = command.arguments;
    if ([arguments count] > 1) {
        NSString* exceptionJson = [arguments objectAtIndex:0];
        BOOL isHandled = [[arguments objectAtIndex:1] boolValue];
        NSDictionary *options = [arguments objectAtIndex:1];

        if (isHandled) {
            BugseeExceptionLoggingOptions * exOptions = nil;
            if (options) {
                exOptions = [[BugseeExceptionLoggingOptions alloc] init];
                exOptions.includeVideo = options[@"includeVideo"] ? [options[@"includeVideo"] boolValue] : YES;
                exOptions.labels = options[@"labels"];
                exOptions.mergingRules = options[@"mergingRules"];
            }
            [Bugsee logException:@"ReactNativeWebException"
                            reason:exceptionJson
                        options:exOptions
                        completion:^{
                CDVPluginResult* pluginResult =
                    [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
                [self.commandDelegate sendPluginResult:pluginResult
                                            callbackId:command.callbackId];
                        }];
        } else {
            [Bugsee logUnhandledException:@"ReactNativeWebException"
                                    reason:exceptionJson
                                completion:^{
                CDVPluginResult* pluginResult =
                    [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
                [self.commandDelegate sendPluginResult:pluginResult
                                            callbackId:command.callbackId];
                                }];
        }
        return;
    } else {
        CDVPluginResult* pluginResult =
            [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                              messageAsString:@"logException: missing parameters!"];
        [self.commandDelegate sendPluginResult:pluginResult
                                    callbackId:command.callbackId];
    }
}

- (void)addSecureRect:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;

    if ([arguments count] == 4) {
        CGFloat x = (CGFloat)[[arguments objectAtIndex:0] integerValue];
        CGFloat y = (CGFloat)[[arguments objectAtIndex:1] integerValue];
        CGFloat width = (CGFloat)[[arguments objectAtIndex:2] integerValue];
        CGFloat height = (CGFloat)[[arguments objectAtIndex:3] integerValue];

        [Bugsee addSecureRect:CGRectMake(x, y, width, height)];

        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"addSecureRect: invalid number of parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)removeSecureRect:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;

    if ([arguments count] == 4) {
        CGFloat x = (CGFloat)[[arguments objectAtIndex:0] integerValue];
        CGFloat y = (CGFloat)[[arguments objectAtIndex:1] integerValue];
        CGFloat width = (CGFloat)[[arguments objectAtIndex:2] integerValue];
        CGFloat height = (CGFloat)[[arguments objectAtIndex:3] integerValue];

        [Bugsee removeSecureRect:CGRectMake(x, y, width, height)];

        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"removeSecureRect: invalid number of parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)getAllSecureRects:(CDVInvokedUrlCommand*)command {
    NSArray* secureRects = [Bugsee getAllSecureRects];
    NSMutableArray* rects = [[NSMutableArray alloc] init];

    for (NSValue * rectValue in secureRects) {
        CGRect rect = [rectValue CGRectValue];

        NSMutableArray* points = [[NSMutableArray alloc] init];
        [points addObject:[NSNumber numberWithInteger:rect.origin.x]];
        [points addObject:[NSNumber numberWithInteger:rect.origin.y]];
        [points addObject:[NSNumber numberWithInteger:rect.size.width]];
        [points addObject:[NSNumber numberWithInteger:rect.size.height]];

        [rects addObject:points];
    }

    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK messageAsArray:rects];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)removeAllSecureRects:(CDVInvokedUrlCommand*)command {
    [Bugsee removeAllSecureRects];

    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)hideKeyboard:(CDVInvokedUrlCommand*)command {
    NSArray* arguments = command.arguments;
    BOOL newState = [[arguments objectAtIndex:0] boolValue];

    [Bugsee hideKeyboard:newState];

    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)captureViewHierarchy:(CDVInvokedUrlCommand*)command {
    [Bugsee captureViewHierarchy];
    
    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)getVersions:(CDVInvokedUrlCommand*)command {
    NSBundle *bundle = [NSBundle mainBundle];
    NSString *version = [bundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    NSString *build = [bundle objectForInfoDictionaryKey:@"CFBundleVersion"];
  
    NSMutableDictionary *versions = [[NSMutableDictionary alloc] init];
    [versions setObject:version forKey:@"version"];
    [versions setObject:build forKey:@"build"];

    NSString *jsonString = @"";

    @try {
        NSData *serializedData = [NSJSONSerialization dataWithJSONObject:versions options:0 error:nil];
        jsonString = [[NSString alloc] initWithData:serializedData encoding:NSUTF8StringEncoding];
    } @catch (NSException *ex) {}
  
    CDVPluginResult* pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK messageAsString:jsonString];
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

@end

