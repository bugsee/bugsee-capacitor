// The ONE place core calls registerPlugin. Rejects from the web implementation carry only a code.
import { registerPlugin } from '@capacitor/core';
import { PLUGIN_NAME, type BugseeWrapperBridge, type ListenerHandle } from './bridge.js';
import { BugseeError, codeFor } from './errors.js';

/** Bridge used where there is no native side (browser, tests of the web build): every call is unavailable. */
export function createUnavailableBridge(): BugseeWrapperBridge {
  const unavailable = (operation: string) => (): Promise<never> =>
    Promise.reject(new BugseeError(codeFor(operation, 'unavailable')));
  const noHandle: ListenerHandle = { remove: () => Promise.resolve() };
  return {
    setWrapperInfo: unavailable('setWrapperInfo'),
    getStatus: unavailable('getStatus'),
    launch: unavailable('launch'),
    stop: unavailable('stop'),
    deleteCollectedDataOnDevice: unavailable('deleteCollectedData'),
    setUserIdentifier: unavailable('setUserIdentifier'),
    getUserIdentifier: unavailable('getUserIdentifier'),
    clearUserIdentifier: unavailable('clearUserIdentifier'),
    setAttribute: unavailable('setAttribute'),
    getAttribute: unavailable('getAttribute'),
    getAllAttributes: unavailable('getAllAttributes'),
    clearAttribute: unavailable('clearAttribute'),
    clearAllAttributes: unavailable('clearAllAttributes'),
    event: unavailable('event'),
    logException: unavailable('logException'),
    logUnhandledException: unavailable('logUnhandledException'),
    testNativeCrash: unavailable('testNativeCrash'),
    upload: unavailable('upload'),
    showReportDialog: unavailable('showReportDialog'),
    notify: unavailable('notify'),
    createReport: unavailable('createReport'),
    readReport: unavailable('readReport'),
    updateReport: unavailable('updateReport'),
    addAttachment: unavailable('addAttachment'),
    uploadReport: unavailable('uploadReport'),
    discardReport: unavailable('discardReport'),
    startTransaction: unavailable('startTransaction'),
    startChildSpan: unavailable('startChildSpan'),
    updateSpan: unavailable('updateSpan'),
    finishSpan: unavailable('finishSpan'),
    captureViewHierarchy: unavailable('captureViewHierarchy'),
    setAppearance: unavailable('setAppearance'),
    getAppearance: unavailable('getAppearance'),
    trace: unavailable('trace'),
    startBlackout: unavailable('startBlackout'),
    endBlackout: unavailable('endBlackout'),
    isBlackout: unavailable('isBlackout'),
    getLaunchOptions: unavailable('getLaunchOptions'),
    getHostLaunchOptions: unavailable('getHostLaunchOptions'),
    getBuildTokenFingerprint: unavailable('getBuildTokenFingerprint'),
    setReportHandler: unavailable('setReportHandler'),
    completeReportHandler: unavailable('completeReportHandler'),
    channelLog: unavailable('channelLog'),
    channelNetworkEvent: unavailable('channelNetworkEvent'),
    channelBreadcrumb: unavailable('channelBreadcrumb'),
    channelNow: unavailable('channelNow'),
    publishSecureRectangles: unavailable('publishSecureRectangles'),
    releaseSecureSurface: unavailable('releaseSecureSurface'),
    wrapperReady: unavailable('wrapperReady'),
    dataReply: unavailable('dataReply'),
    addListener: () => Promise.resolve(noHandle), // lifecycle, pageChanged, dataRequest: never fire without native
  };
}

let cached: BugseeWrapperBridge | undefined;

/** Lazily registers the native plugin (no import-time side effect) and memoises the proxy. */
export function nativeBridge(): BugseeWrapperBridge {
  if (!cached) {
    cached = registerPlugin<BugseeWrapperBridge>(PLUGIN_NAME, { web: () => createUnavailableBridge() });
  }
  return cached;
}
