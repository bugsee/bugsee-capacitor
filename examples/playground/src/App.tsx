import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Bugsee } from '@bugsee/capacitor';
import { ActionList } from './ActionList';
import { dataActions } from './actions/data';
import { errorActions } from './actions/errors';
import { captureActions } from './actions/capture';
import { networkActions } from './actions/network';
import { networkDemos } from './network-demos';
import { perfActions } from './actions/perf';
import { reportActions } from './actions/reports';
import { viewHierarchyActions } from './actions/view-hierarchy';
import { appearanceActions } from './actions/appearance';
import { lifecycleActions } from './actions/lifecycle';
import { SECURE_RECT_SAMPLE_ID, SECURE_SAMPLE_ID, privacyActions } from './actions/privacy';
import { Scanner } from './Scanner';
import { session } from './storage';
import { parsePastedToken, parseQrPayload } from './lib/token';
import { nextLaunchState, resolvedLaunchState, type Launch } from './lib/launch-state';
import { LOG_LEVELS, SIGNAL_CHOICES, chosenSignals, planLaunch, restoreOptions, withOption, type LaunchOptions } from './lib/launch-options';

export function App() {
  const [token, setToken] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  const [scanning, setScanning] = useState(false);
  const [auto, setAuto] = useState(false);
  const [launch, setLaunch] = useState<Launch>('not launched');
  const ownLaunch = useRef(false);
  // Bumped by Stop: a Launch still reading its stored options (before the SDK was asked) is abandoned instead of starting the SDK after the Stop.
  const stopEpoch = useRef(0);
  const [tab, setTab] = useState<'setup' | 'capture' | 'data' | 'privacy' | 'errors' | 'reports' | 'perf' | 'lifecycle'>('setup');
  const [options, setOptions] = useState<LaunchOptions>({});
  // While launching or launched the SDK keeps the token and options it started with: Stop first to change them.
  const busy = launch === 'launching' || launch === 'launched' || launch === 'stop failed';

  const changeOption = <K extends keyof LaunchOptions>(key: K, value: LaunchOptions[K] | undefined) => {
    const next = withOption(options, key, value);
    setOptions(next);
    void session.saveOptions(next);
  };

  const doLaunch = async (t: string, epoch = stopEpoch.current) => {
    const stored = await session.load();
    if (epoch !== stopEpoch.current) return; // Stop was pressed while the stored options were read
    const plan = planLaunch(restoreOptions(stored.options), Capacitor.isNativePlatform());
    if (!plan.ok) {
      setLaunch('not launched');
      setMessage(plan.message);
      return;
    }
    setLaunch('launching');
    ownLaunch.current = true;
    try {
      const before = Bugsee.getStatus();
      await Bugsee.launch(t, plan.options);
      const after = resolvedLaunchState(before, Bugsee.getStatus());
      setLaunch(after);
      if (after === 'not launched') setMessage('The SDK is stopped (it stopped on its own): press Stop, then Launch, or use Relaunch on the Lifecycle tab.');
    } catch (e) {
      setLaunch('failed');
      setMessage(`Launch failed: ${(e as { code?: string }).code ?? 'unknown'}`);
    } finally {
      ownLaunch.current = false;
    }
  };

  // A relaunch from the Lifecycle tab changes the SDK's state without going through the Setup buttons: follow the SDK's own status.
  useEffect(() => {
    const sub = Bugsee.onStatusChange((status) => {
      const own = ownLaunch.current; // read now: a state updater may run in a later render
      setLaunch((now) => nextLaunchState(now, status, own));
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const epoch = stopEpoch.current; // a Stop pressed while this first read runs abandons the startup auto-launch too
    void session.load().then((s) => {
      setToken(s.token);
      setAuto(s.autoLaunch);
      setOptions(restoreOptions(s.options));
      if (s.token && s.autoLaunch) void doLaunch(s.token, epoch);
    });
  }, []);

  const accept = async (result: ReturnType<typeof parsePastedToken>) => {
    const live = Bugsee.getStatus();
    if (busy || live === 'launching' || live === 'launched' || live === 'stopping') return setMessage('Stop Bugsee first: a running session keeps the token it was launched with.');
    if (!result.ok) return setMessage('Not a Bugsee app token');
    await session.saveToken(result.token);
    setToken(result.token);
    setDraft('');
    setScanning(false);
    setMessage('Token saved on this device.');
  };

  return (
    <main style={{ padding: 16, fontFamily: 'system-ui', maxWidth: 560, margin: '0 auto' }}>
      <h1>Bugsee Playground</h1>
      <p>
        Bugsee: <b>{launch}</b>
      </p>
      <nav>
        <button disabled={tab === 'setup'} onClick={() => setTab('setup')}>Setup</button>{' '}
        <button disabled={tab === 'capture'} onClick={() => setTab('capture')}>Capture</button>{' '}
        <button disabled={tab === 'data'} onClick={() => setTab('data')}>Data</button>{' '}
        <button disabled={tab === 'errors'} onClick={() => setTab('errors')}>Errors</button>{' '}
        <button disabled={tab === 'reports'} onClick={() => setTab('reports')}>Reports</button>{' '}
        <button disabled={tab === 'perf'} onClick={() => setTab('perf')}>Perf</button>{' '}
        <button disabled={tab === 'lifecycle'} onClick={() => setTab('lifecycle')}>Lifecycle</button>{' '}
        <button disabled={tab === 'privacy'} onClick={() => setTab('privacy')}>Privacy</button>
      </nav>
      {/* Always on screen (every tab), so a secure call made on the Privacy tab still has its box after a tab change, a Stop or a Launch. */}
      <div id={SECURE_SAMPLE_ID} style={{ border: '2px dashed #c00', padding: 6, margin: '6px 0' }}>
        Element box. Card 4111 1111 1111 1111 (a test number).
      </div>
      <div id={SECURE_RECT_SAMPLE_ID} style={{ border: '2px dashed #06c', padding: 6, margin: '6px 0' }}>
        Rectangle box.
      </div>
      {tab === 'privacy' && <ActionList actions={privacyActions} api={Bugsee} ready />}
      {tab === 'data' && <ActionList actions={dataActions} api={Bugsee} ready={launch === 'launched'} />}
      {tab === 'reports' && <ActionList actions={reportActions} api={Bugsee} ready={launch === 'launched'} />}
      {tab === 'perf' && <ActionList actions={perfActions} api={Bugsee} ready={launch === 'launched'} />}
      {tab === 'reports' && <ActionList actions={viewHierarchyActions} api={Bugsee} ready={launch === 'launched'} />}
      {tab === 'reports' && <ActionList actions={appearanceActions} api={Bugsee} ready />}
      {tab === 'lifecycle' && <ActionList actions={lifecycleActions} api={Bugsee} ready={true} />}
      {tab === 'capture' && (
        <ActionList
          actions={captureActions}
          api={{ ...Bugsee, console, history, fetchDemo: async () => (await fetch('https://httpbin.org/get')).status }}
          ready={launch === 'launched'}
        />
      )}
      {tab === 'capture' && <ActionList actions={networkActions} api={{ ...Bugsee, ...networkDemos }} ready={launch === 'launched'} />}
      {tab === 'errors' && (
        <ActionList
          actions={errorActions}
          api={{
            ...Bugsee,
            logException: Bugsee.logException,
            throwLater: () => void setTimeout(() => { throw new Error('Uncaught demo error'); }, 0),
            rejectLater: () => void Promise.reject(new Error('Unhandled rejection demo')),
          }}
          ready={launch === 'launched'}
        />
      )}
      {tab === 'setup' && <>
      <h2>Setup</h2>
      <p>{token ? `Token set (…${token.slice(-4)})` : 'No token yet. Without one the app runs without Bugsee.'}</p>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Paste the app token"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        style={{ width: '100%', padding: 8, boxSizing: 'border-box' }}
      />
      <p>
        <button disabled={busy} onClick={() => void accept(parsePastedToken(draft))}>Save pasted token</button>{' '}
        <button disabled={busy} onClick={() => setScanning((s) => !s)}>{scanning ? 'Stop scanning' : 'Scan QR'}</button>
        {busy && ' (Stop Bugsee to change the token)'}
      </p>
      {scanning && (
        <Scanner
          onText={(t) => void accept(parseQrPayload(t))}
          onUnavailable={() => {
            setScanning(false);
            setMessage('Camera not available. Paste the token instead.');
          }}
        />
      )}
      <fieldset>
        <legend>Launch options (used at the next launch: Stop, then Launch)</legend>
        <p>
          <label>
            Crash signals:{' '}
            <select
              value={chosenSignals(options) === undefined ? '' : String(chosenSignals(options))}
              onChange={(e) => changeOption('captureCrashSignals', e.target.value === '' ? undefined : Number(e.target.value))}
            >
              <option value="">SDK default (none sent)</option>
              {SIGNAL_CHOICES.map((c) => (
                <option key={c.value} value={String(c.value)}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>{' '}
          <button onClick={() => changeOption('captureCrashSignals', SIGNAL_CHOICES[0]!.value)}>Use all six signals</button>
        </p>
        <p>
          <label>
            <input type="checkbox" checked={options.detectCrash !== false} onChange={(e) => changeOption('detectCrash', e.target.checked)} /> Crash
            detection (native crashes and uncaught JavaScript errors)
          </label>
        </p>
        <p>
          <label>
            <input type="checkbox" checked={options.captureBreadcrumbs === true} onChange={(e) => changeOption('captureBreadcrumbs', e.target.checked)} /> Breadcrumbs
          </label>
        </p>
        <p>
          <label>
            <input type="checkbox" checked={options.captureNetwork !== false} onChange={(e) => changeOption('captureNetwork', e.target.checked ? undefined : false)} /> Network
            capture (off stops the wrapper's capture of the web view's requests)
          </label>
        </p>
        <p>
          <label>
            <input type="checkbox" checked={options.captureWebviewNetwork !== false} onChange={(e) => changeOption('captureWebviewNetwork', e.target.checked ? undefined : false)} /> Web view
            network (fetch and XMLHttpRequest)
          </label>{' '}
          <label>
            <input type="checkbox" checked={options.captureWebviewWebsocket !== false} onChange={(e) => changeOption('captureWebviewWebsocket', e.target.checked ? undefined : false)} /> Web view
            WebSocket
          </label>
        </p>
        <p>
          <label>
            Log level:{' '}
            <select
              value={options.captureLogsLevel !== undefined && (LOG_LEVELS as readonly string[]).includes(options.captureLogsLevel) ? options.captureLogsLevel : ''}
              onChange={(e) => changeOption('captureLogsLevel', e.target.value === '' ? undefined : (e.target.value as (typeof LOG_LEVELS)[number]))}
            >
              <option value="">SDK default</option>
              {LOG_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </p>
      </fieldset>
      <p>
        <label>
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked);
              void session.setAutoLaunch(e.target.checked);
            }}
          />{' '}
          Launch automatically on the next start (needed to send crash reports)
        </label>
      </p>
      <p>
        <button disabled={!token || busy} onClick={() => token && void doLaunch(token)}>
          Launch Bugsee
        </button>{' '}
        <button
          // Always enabled: a Stop queues behind a launch in flight, and it is the way out after the SDK stopped on its own or a relaunch left Setup on 'launching'.
          onClick={() => {
            stopEpoch.current += 1;
            return void Bugsee.stop().then(
              () => setLaunch('not launched'),
              (e: unknown) => {
                setLaunch('stop failed');
                setMessage(`Stop failed: ${(e as { code?: string }).code ?? 'unknown'}. Press Stop to try again.`);
              },
            );
          }}
        >
          Stop
        </button>{' '}
        <button
          disabled={!token}
          onClick={() => void session.clearToken().then(() => { setToken(null); setAuto(false); setMessage('Token removed.'); })}
        >
          Forget token
        </button>
      </p>
      </>}
      {message && <p role="status">{message}</p>}
    </main>
  );
}
