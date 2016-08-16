#import <Cordova/CDVPlugin.h>

@interface BugseePlugin : CDVPlugin

- (void)launch:(CDVInvokedUrlCommand*)command;

- (void)event:(CDVInvokedUrlCommand*)command;
- (void)trace:(CDVInvokedUrlCommand*)command;

- (void)showReportDialog:(CDVInvokedUrlCommand*)command;
- (void)upload:(CDVInvokedUrlCommand*)command;

- (void)pause:(CDVInvokedUrlCommand*)command;
- (void)resume:(CDVInvokedUrlCommand*)command;

@end
