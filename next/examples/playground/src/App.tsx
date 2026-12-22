import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Bugsee } from 'bugsee-capacitor';
import { ActionList } from './ActionList';
import { dataActions } from './actions/data';
import { errorActions } from './actions/errors';
import { captureActions } from './actions/capture';
import { perfActions } from './actions/perf';
import { reportActions } from './actions/reports';
import { lifecycleActions } from './actions/lifecycle';
import { SECURE_RECT_SAMPLE_ID, SECURE_SAMPLE_ID, privacyActions } from './actions/privacy';
import { Scanner } from './Scanner';
import { session } from './storage';
import { parsePastedToken, parseQrPayload } from './lib/token';
import { LOG_LEVELS, SIGNAL_CHOICES, chosenSignals, planLaunch, restoreOptions, withOption, type LaunchOptions } from './lib/launch-options';
import type { SharedLaunchOptions } from 'bugsee-capacitor';

// 'stop failed': native may still be running with the old token, so token and launch changes stay blocked until a Stop succeeds.
type Launch = 'not launched' | 'launching' | 'launched' | 'failed' | 'stop failed';

export function App() {
  const [token, setToken] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  const [scanning, setScanning] = useState(false);
  const [auto, setAuto] = useState(false);
  const [launch, setLaunch] = useState<Launch>('not launched');
  const [tab, setTab] = useState<'setup' | 'capture' | 'data' | 'privacy' | 'errors' | 'reports' | 'perf' | 'lifecycle'>('setup');
  const [options, setOptions] = useState<LaunchOptions>({});
  // While launching or launched the SDK keeps the token and options it started with: Stop first to change them.
  const busy = launch === 'launching' || launch === 'launched' || launch === 'stop failed';

  const changeOption = <K extends keyof SharedLaunchOptions>(key: K, value: SharedLaunchOptions[K] | undefined) => {
    const next = withOption(options, key, value);
    setOptions(next);
    void session.saveOptions(next);
  };

  const doLaunch = async (t: string) => {
    const plan = planLaunch(restoreOptions((await session.load()).options), Capacitor.isNativePlatform());
    if (!plan.ok) {
      setLaunch('not launched');
      setMessage(plan.message);
      return;
    }
    setLaunch('launching');
    try {
      await Bugsee.launch(t, plan.options);
      setLaunch('launched');
    } catch (e) {
      setLaunch('failed');
      setMessage(`Launch failed: ${(e as { code?: string }).code ?? 'unknown'}`);
    }
  };

  useEffect(() => {
    void session.load().then((s) => {
      setToken(s.token);
      setAuto(s.autoLaunch);
      setOptions(restoreOptions(s.options));
      if (s.token && s.autoLaunch) void doLaunch(s.token);
    });
  }, []);

  const accept = async (result: ReturnType<typeof parsePastedToken>) => {
    if (busy) return setMessage('Stop Bugsee first: a running session keeps the token it was launched with.');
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
      {tab === 'lifecycle' && <ActionList actions={lifecycleActions} api={Bugsee} ready={true} />}
      {tab === 'capture' && (
        <ActionList
          actions={captureActions}
          api={{ ...Bugsee, console, fetchDemo: async () => (await fetch('https://httpbin.org/get')).status }}
          ready={launch === 'launched'}
        />
      )}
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
            Crash signals (required, the SDK has no default yet):{' '}
            <select
              value={chosenSignals(options) === undefined ? '' : String(chosenSignals(options))}
              onChange={(e) => changeOption('captureCrashSignals', e.target.value === '' ? undefined : Number(e.target.value))}
            >
              <option value="">Not chosen</option>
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
          disabled={launch !== 'launched' && launch !== 'failed' && launch !== 'stop failed'}
          onClick={() =>
            void Bugsee.stop().then(
              () => setLaunch('not launched'),
              (e: unknown) => {
                setLaunch('stop failed');
                setMessage(`Stop failed: ${(e as { code?: string }).code ?? 'unknown'}. Press Stop to try again.`);
              },
            )
          }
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
