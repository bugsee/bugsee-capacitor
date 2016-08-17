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

@end
