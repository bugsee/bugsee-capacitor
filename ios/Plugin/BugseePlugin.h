#import <Foundation/Foundation.h>
#import <Capacitor/Capacitor.h>

@interface BugseePlugin : CAPPlugin

// --- lifecycle ---
- (void)launch:(CAPPluginCall*)call;
- (void)relaunch:(CAPPluginCall*)call;
- (void)stop:(CAPPluginCall*)call;
- (void)pause:(CAPPluginCall*)call;
- (void)resume:(CAPPluginCall*)call;

// --- reporting ---
- (void)upload:(CAPPluginCall*)call;
- (void)showReportDialog:(CAPPluginCall*)call;
- (void)showFeedbackUI:(CAPPluginCall*)call;
- (void)setDefaultFeedbackGreeting:(CAPPluginCall*)call;

// --- events / traces / logs ---
- (void)event:(CAPPluginCall*)call;
- (void)trace:(CAPPluginCall*)call;
- (void)log:(CAPPluginCall*)call;
- (void)logNetworkEvent:(CAPPluginCall*)call;
- (void)logException:(CAPPluginCall*)call;

// --- attributes ---
- (void)setAttribute:(CAPPluginCall*)call;
- (void)getAttribute:(CAPPluginCall*)call;
- (void)clearAttribute:(CAPPluginCall*)call;
- (void)clearAllAttributes:(CAPPluginCall*)call;

// --- email ---
- (void)setEmail:(CAPPluginCall*)call;
- (void)getEmail:(CAPPluginCall*)call;
- (void)clearEmail:(CAPPluginCall*)call;

// --- secure rectangles ---
- (void)addSecureRect:(CAPPluginCall*)call;
- (void)removeSecureRect:(CAPPluginCall*)call;
- (void)getAllSecureRects:(CAPPluginCall*)call;
- (void)removeAllSecureRects:(CAPPluginCall*)call;

// --- misc ---
- (void)hideKeyboard:(CAPPluginCall*)call;
- (void)captureViewHierarchy:(CAPPluginCall*)call;
- (void)getVersions:(CAPPluginCall*)call;

@end
