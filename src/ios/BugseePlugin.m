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
    if ([arguments count] > 0) {
        
        NSString *appToken = [arguments objectAtIndex:0];

        [Bugsee sharedInstance].wrapperInfo = @{
                                    @"type": @"CORDOVA",
                                    @"version": BUGSEE_PLUGIN_VERSION,
                                    @"build": BUGSEE_PLUGIN_BUILD,
                                 };
        
        if ([arguments count] > 1) {
            instance = [Bugsee launchWithToken:appToken
                                    andOptions:[arguments objectAtIndex:1]];
        } else {
            instance = [Bugsee launchWithToken:appToken];
        }
        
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

- (void)showReportController:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;
    
    if ([arguments count] > 0) {
        [Bugsee showReportControllerWithSummary:[arguments objectAtIndex:0]
                                      description:[arguments objectAtIndex:1]
                                         severity:[[arguments objectAtIndex:2] intValue]];
    } else {
        [Bugsee showReportController];
    }
    
    pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];

    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)registerEvent:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;

    if ([arguments count] > 1) {
        [Bugsee registerEvent:[arguments objectAtIndex:0]
                     withParams:[arguments objectAtIndex:1]];
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"registerEvent: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}

- (void)traceKey:(CDVInvokedUrlCommand*)command {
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

- (void)reportAssert:(CDVInvokedUrlCommand*)command {
    CDVPluginResult* pluginResult = nil;
    NSArray* arguments = command.arguments;

    if ([arguments count] > 1) {
        [Bugsee validateAssert:NO
                   withSummary:[arguments objectAtIndex:0]
                andDescription:[arguments objectAtIndex:1]];
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_OK];
    } else {
        pluginResult = [CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                         messageAsString:@"reportAssert: missing parameters!"];
    }
    
    [self.commandDelegate sendPluginResult:pluginResult callbackId:command.callbackId];
}


@end
