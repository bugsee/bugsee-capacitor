#import "BugseePlugin.h"
#import "BugseePluginVersion.h"
#import "Bugsee.h"


@implementation BugseePlugin

- (id)init {
    self = [super init];
    if (self) {
    }
    return self;
}

- (void)launch:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    Bugsee *instance = nil;
    NSMutableDictionary *options;
    if ([arguments count] > 0) {
        
        NSString *appToken = [arguments objectAtIndex:0];
        if ([arguments count] > 1) {
            options = [NSMutableDictionary dictionaryWithDictionary:[arguments objectAtIndex:1]];;
        } else {
            options = [NSMutableDictionary new];
        }
        
        [options setObject:@{
                             @"type": @"CORDOVA",
                             @"version": BUGSEE_PLUGIN_VERSION,
                             @"build": BUGSEE_PLUGIN_BUILD,
                             } forKey:@"wrapper_info"];
        
        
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
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 1) {
        NSString* exceptionJson = [arguments objectAtIndex:0];
        BOOL isHandled = [arguments objectAtIndex:1];
        NSMutableArray* frames = [NSMutableArray array];

        [Bugsee logException:@"CordovaWebException" 
                reason:exceptionJson
                frames:frames
                type:@"cordova"
                handled:isHandled];
        
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"logException: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)getAppVersion:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    
    NSString* version = [[[NSBundle mainBundle] infoDictionary] objectForKey:@"CFBundleShortVersionString"];
    NSString* build = [[[NSBundle mainBundle] infoDictionary] objectForKey:(NSString *)kCFBundleVersionKey];
    NSString* verLine = [NSString stringWithFormat:@"%@/%@", version, build];

    pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK messageAsString:verLine];
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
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

@end

