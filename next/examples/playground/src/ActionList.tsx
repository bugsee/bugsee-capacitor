import { useState } from 'react';
import type { Action } from './actions/types';
import { CALL_STYLE, WRAP_STYLE } from './lib/call-style';

/** Renders a catalogue: each row shows the exact call, an Expect line, a Run button and the last result. */
export function ActionList<Api>(props: { actions: ReadonlyArray<Action<Api>>; api: Api; ready: boolean }) {
  const [results, setResults] = useState<Record<string, string>>({});
  const run = async (action: Action<Api>) => {
    if (action.destructive && !window.confirm(`${action.title} will end the app. Continue?`)) return;
    let text: string;
    try {
      text = await action.run(props.api);
    } catch (e) {
      text = `Failed: ${(e as { code?: string }).code ?? 'unknown'}`;
    }
    setResults((r) => ({ ...r, [action.id]: text }));
  };
  return (
    <div>
      {!props.ready && <p role="status">Bugsee not launched. Launch it on the Setup tab first.</p>}
      {props.actions.map((a) => (
        <section key={a.id} style={{ borderTop: '1px solid #ddd', padding: '8px 0' }}>
          <b>{a.title}</b>
          <pre style={CALL_STYLE}>{a.call}</pre>
          <small style={WRAP_STYLE}>Expect: {a.expect}</small>
          <div>
            <button disabled={!props.ready} onClick={() => void run(a)}>
              Run
            </button>{' '}
            <span style={WRAP_STYLE} data-testid={`result-${a.id}`}>{results[a.id]}</span>
          </div>
        </section>
      ))}
    </div>
  );
}
