import type { ApmApi } from '@bugsee/capacitor';
import type { Action } from './types';

const done = (): string => 'done';

/** Runs a call that is meant to be refused and shows its code. */
async function refused(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
    return 'accepted (unexpected)';
  } catch (caught) {
    return (caught as { code?: string }).code ?? 'rejected';
  }
}

/**
 * Runs a setter call. An iOS SDK build that lacks the setter answers `bugsee.updateSpan.unavailable`: that is shown as the row's result,
 * and the action still goes on to finish its spans (a reject here must not leave a transaction open). Any other reject is thrown.
 */
async function unavailableOr(call: () => Promise<unknown>): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (caught) {
    const code = (caught as { code?: string }).code;
    if (code === 'bugsee.updateSpan.unavailable') return code;
    throw caught;
  }
}

export const perfActions: ReadonlyArray<Action<ApmApi>> = [
  {
    id: 'transaction',
    title: 'Run a transaction with a child span',
    call: "Bugsee.startTransaction('Playground checkout', 'ui.action', { cart: 2 }) then startChild, setAttribute, finish, finish",
    expect: 'A transaction "Playground checkout" with the attribute cart = 2 and one child span db.query (description "select cart", attribute rows = 2) shows in the performance view, both ending ok.',
    run: async (api) => {
      const transaction = await api.startTransaction('Playground checkout', 'ui.action', { cart: 2 });
      const child = await transaction.startChild('db.query', 'select cart');
      await child.setAttribute('rows', 2);
      await child.finish();
      await transaction.finish();
      return `trace ${transaction.traceId || '(inert)'}`;
    },
  },
  {
    id: 'status',
    title: 'Finish spans with a status',
    call: "Bugsee.startTransaction('Playground failure', 'ui.action') then startChild, setStatus('timeout'), finish('error'), finish('error')",
    expect: 'A transaction "Playground failure" ends with status error; its child span ends with status error (the status given to finish replaces the earlier timeout). On an iOS SDK build without the status setter the row shows bugsee.updateSpan.unavailable and both spans still finish.',
    run: async (api) => {
      const transaction = await api.startTransaction('Playground failure', 'ui.action');
      const child = await transaction.startChild('network.request', 'GET /cart');
      const note = await unavailableOr(() => child.setStatus('timeout'));
      await child.finish('error');
      await transaction.finish('error');
      return note ?? done();
    },
  },
  {
    id: 'rename',
    title: 'Rename a span and change its description',
    call: "Bugsee.startTransaction('Playground rename', 'ui.action') then setName, setDescription, finish",
    expect: 'The span shows the operation "ui.renamed" and the description "renamed from code". On an iOS SDK build without the description setter the row shows bugsee.updateSpan.unavailable; the operation is still renamed and the span still finishes.',
    run: async (api) => {
      const transaction = await api.startTransaction('Playground rename', 'ui.action');
      await transaction.setName('ui.renamed');
      const note = await unavailableOr(() => transaction.setDescription('renamed from code'));
      await transaction.finish();
      return note ?? done();
    },
  },
  {
    id: 'parent-first',
    title: 'Finish a parent before its child',
    call: "Bugsee.startTransaction('Playground parent', 'ui.action') then startChild, finish (parent), setName (child)",
    expect: 'The call on the child is refused with bugsee.updateSpan.stale (finishing the parent cancelled the child). The child shows as cancelled.',
    run: async (api) => {
      const transaction = await api.startTransaction('Playground parent', 'ui.action');
      const child = await transaction.startChild('db.query');
      await transaction.finish();
      return refused(() => child.setName('too late'));
    },
  },
  {
    id: 'finish-twice',
    title: 'Finish a span twice',
    call: "Bugsee.startTransaction('Playground twice', 'ui.action') then finish, finish, setName",
    expect: 'The second finish does nothing and resolves; the call after it is refused with bugsee.updateSpan.stale.',
    run: async (api) => {
      const transaction = await api.startTransaction('Playground twice', 'ui.action');
      await transaction.finish();
      await transaction.finish();
      return refused(() => transaction.setName('again'));
    },
  },
  {
    id: 'left-open',
    title: 'Start a transaction and leave it open',
    call: "Bugsee.startTransaction('Playground left open', 'ui.action')",
    expect: 'No finish is called. The transaction is cancelled when you Stop the SDK, Relaunch it from the Lifecycle tab or reload the page; at most 128 open spans are kept, the oldest cancelled first.',
    run: async (api) => (await api.startTransaction('Playground left open', 'ui.action'), done()),
  },
  {
    id: 'invalid',
    title: 'Start a transaction with a blank name',
    call: "Bugsee.startTransaction('', 'ui.action')",
    expect: 'The call is refused with bugsee.startTransaction.invalid before anything reaches the SDK; no transaction appears.',
    run: async (api) => refused(() => api.startTransaction('', 'ui.action')),
  },
];
