// Compiled (never run) by tests/launch-options.test.ts: what the typed LaunchOptions accepts and refuses. Every `@ts-expect-error`
// line must fail to compile, and every other line must compile.
import { Bugsee } from '../../packages/plugin/src/index';
import type { AndroidLaunchOptions, IosLaunchOptions, LaunchOptions, SharedLaunchOptions } from '../../packages/plugin/src/index';

export const typed: LaunchOptions = {
  captureCrashSignals: 63,
  captureLogs: true,
  captureLogsLevel: 'Warning',
  captureVideoQuality: 'High',
  reportingDefaultsBugPriority: 'VeryLow',
  reportingDefaultsCrashPriority: 'Low',
  ios: { captureCrashHandlerType: 'MachAndBSD', reportingUiStyle: 'Dusk' },
  android: { captureVideoMode: 'V2', detectExitLowMemory: true },
  'com.bugsee.option.capture.network': false,
};

const shared: SharedLaunchOptions = { configDuration: 30 };
const ios: IosLaunchOptions = { captureBluetoothStatus: true };
const android: AndroidLaunchOptions = { captureRespectFlagSecure: false };
export const parts = [shared, ios, android];

// A map built at run time (the type the option argument had before) still compiles.
declare const dynamic: Record<string, unknown>;
export const legacy: Promise<void> = Bugsee.launch('token', dynamic);
export const fromRaw: Promise<void> = Bugsee.launch('token', { 'com.bugsee.option.capture.crash-signals': 63 });

// @ts-expect-error a typo in a typed name
export const typo: LaunchOptions = { captureLogz: true };
// @ts-expect-error a wrong value type
export const wrongType: LaunchOptions = { captureLogs: 'yes' };
// @ts-expect-error an enum name outside the union
export const wrongEnum: LaunchOptions = { captureLogsLevel: 'Loud' };
// @ts-expect-error an iOS-only option is not a top-level name
export const iosAtTop: LaunchOptions = { captureCrashHandlerType: 'BSD' };
// @ts-expect-error an Android-only option does not go in the iOS section
export const androidInIos: LaunchOptions = { ios: { captureVideoMode: 'V2' } };
// @ts-expect-error a shared option does not go in a section
export const sharedInSection: LaunchOptions = { android: { captureLogs: true } };
