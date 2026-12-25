// How the Setup tab's launch state follows the SDK's own status (a relaunch from the Lifecycle tab bypasses the Setup buttons).
// 'stop failed': native may still be running with the old token, so token and launch changes stay blocked until a Stop succeeds.
export type Launch = 'not launched' | 'launching' | 'launched' | 'failed' | 'stop failed';

export function nextLaunchState(now: Launch, status: string, ownLaunchRunning = false): Launch {
  if (status === 'launching') return 'launching';
  if (status === 'launched') return 'launched';
  // While Setup's own launch() runs, a 'stopped' is the status the hub starts from, not a stop: that launch() settles the state. A launch started elsewhere (Relaunch) that ends 'stopped' does clear it.
  if (status === 'stopped') return now === 'failed' || now === 'stop failed' || (now === 'launching' && ownLaunchRunning) ? now : 'not launched';
  return now;
}

/**
 * What Setup shows once `launch()` resolves. A launch that resolves with the status `stopped` both before and after the call is the cached result
 * of an earlier launch (the SDK stopped on its own). After a Stop, or before the first launch, there is no status before the call.
 */
export function resolvedLaunchState(before: string | undefined, after: string | undefined): Launch {
  return before === 'stopped' && after === 'stopped' ? 'not launched' : 'launched';
}
