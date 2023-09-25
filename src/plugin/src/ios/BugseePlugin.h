#import <Cordova/CDVPlugin.h>

@interface BugseePlugin : CDVPlugin

- (void)launch:(CDVInvokedUrlCommand*)command;
- (void)relaunch:(CDVInvokedUrlCommand*)command;
- (void)stop:(CDVInvokedUrlCommand*)command;

- (void)event:(CDVInvokedUrlCommand*)command;
- (void)trace:(CDVInvokedUrlCommand*)command;

- (void)showReportDialog:(CDVInvokedUrlCommand*)command;
- (void)upload:(CDVInvokedUrlCommand*)command;

- (void)pause:(CDVInvokedUrlCommand*)command;
- (void)resume:(CDVInvokedUrlCommand*)command;

- (void)log:(CDVInvokedUrlCommand*)command;
- (void)logNetworkEvent:(CDVInvokedUrlCommand*)command;

- (void)showFeedbackUI:(CDVInvokedUrlCommand*)command;
- (void)setDefaultFeedbackGreeting:(CDVInvokedUrlCommand*)command;

- (void)setAttribute:(CDVInvokedUrlCommand*)command;
- (void)getAttribute:(CDVInvokedUrlCommand*)command;
- (void)clearAttribute:(CDVInvokedUrlCommand*)command;
- (void)clearAllAttributes:(CDVInvokedUrlCommand*)command;

- (void)setEmail:(CDVInvokedUrlCommand*)command;
- (void)getEmail:(CDVInvokedUrlCommand*)command;
- (void)clearEmail:(CDVInvokedUrlCommand*)command;

- (void)logException:(CDVInvokedUrlCommand*)command;

- (void)getVersions:(CDVInvokedUrlCommand*)command;

- (void)addSecureRect:(CDVInvokedUrlCommand*)command;
- (void)removeSecureRect:(CDVInvokedUrlCommand*)command;
- (void)getAllSecureRects:(CDVInvokedUrlCommand*)command;
- (void)removeAllSecureRects:(CDVInvokedUrlCommand*)command;

- (void)hideKeyboard:(CDVInvokedUrlCommand*)command;

- (void)captureViewHierarchy:(CDVInvokedUrlCommand *)command;

@end
