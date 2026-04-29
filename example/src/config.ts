// ----------------------------------------------------------------------------
// Hardcoded Bugsee tokens for the test app.
//
// The two platforms typically have separate apps (and therefore separate
// tokens) on the Bugsee dashboard. The right token is picked at startup
// based on Capacitor.getPlatform().
//
// This is fine for a TEST APP. Do NOT do this in a production app —
// production apps should fetch tokens from a secure source.
// ----------------------------------------------------------------------------

export const TOKENS = {
    ios: "<<PUT_YOUR_IOS_BUGSEE_TOKEN_HERE>>",
    android: "<<PUT_YOUR_ANDROID_BUGSEE_TOKEN_HERE>>",
};
