#import <Cordova/CDVPlugin.h>

@interface BugseePlugin : CDVPlugin

- (void)launch:(CDVInvokedUrlCommand*)command;
- (void)showReportController:(CDVInvokedUrlCommand*)command;
- (void)registerEvent:(CDVInvokedUrlCommand*)command;
- (void)traceKey:(CDVInvokedUrlCommand*)command;
- (void)uploadWithSummary:(CDVInvokedUrlCommand*)command;
- (void)reportAssert:(CDVInvokedUrlCommand*)command;

@end
