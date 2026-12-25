import { describe, expect, it } from 'vitest';
import { nextLaunchState, resolvedLaunchState } from './launch-state';

describe('nextLaunchState', () => {
  it('follows launching and launched, even over a failure', () => {
    expect(nextLaunchState('stop failed', 'launching')).toBe('launching');
    expect(nextLaunchState('failed', 'launched')).toBe('launched');
  });
  it('a stop clears the state but keeps a failure', () => {
    expect(nextLaunchState('launched', 'stopped')).toBe('not launched');
    expect(nextLaunchState('failed', 'stopped')).toBe('failed');
    expect(nextLaunchState('stop failed', 'stopped')).toBe('stop failed');
    expect(nextLaunchState('launching', 'stopped', true)).toBe('launching'); // the hub's starting status during Setup's own launch
    expect(nextLaunchState('launching', 'stopped')).toBe('not launched'); // a launch started elsewhere that ended stopped
  });
  it('ignores stopping and unknown statuses', () => {
    expect(nextLaunchState('launched', 'stopping')).toBe('launched');
    expect(nextLaunchState('failed', 'whatever')).toBe('failed');
  });
});

describe('resolvedLaunchState', () => {
  it('is not launched only when the status read stopped before and after', () => {
    expect(resolvedLaunchState('stopped', 'stopped')).toBe('not launched');
    expect(resolvedLaunchState(undefined, 'stopped')).toBe('launched');
    expect(resolvedLaunchState('stopped', 'launched')).toBe('launched');
    expect(resolvedLaunchState(undefined, undefined)).toBe('launched');
  });
});
