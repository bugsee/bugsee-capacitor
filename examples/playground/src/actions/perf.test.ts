import { describe, expect, it } from 'vitest';
import { perfActions } from './perf';
import { checkCatalogue } from './types';
import type { ApmApi, Span, Transaction } from '@bugsee/capacitor';

function fake(opts: { rejectCode?: string; staleAfterFinish?: boolean; failSetters?: string } = {}) {
  const calls: unknown[][] = [];
  // A parent's finish ends the children under it, as the SDK does: the spans of one tree share the flag of their root.
  const make = (path: string, root: { finished: boolean } = { finished: false }): Span & Transaction => {
    const rec = (name: string, fail?: boolean) => async (...a: unknown[]) => {
      calls.push([`${path}.${name}`, ...a]);
      if (opts.failSetters && (name === 'setDescription' || name === 'setStatus')) throw Object.assign(new Error('x'), { code: opts.failSetters });
      if (fail) throw Object.assign(new Error('x'), { code: opts.rejectCode });
      if (root.finished && opts.staleAfterFinish && name !== 'finish') throw Object.assign(new Error('x'), { code: 'bugsee.updateSpan.stale' });
      if (name === 'finish' && path === 'tx') root.finished = true;
    };
    return {
      spanId: 's',
      traceId: 't',
      sampled: true,
      setName: rec('setName'),
      setDescription: rec('setDescription'),
      setAttribute: rec('setAttribute'),
      setStatus: rec('setStatus'),
      finish: rec('finish'),
      startChild: async (...a: unknown[]) => (calls.push([`${path}.startChild`, ...a]), make(`${path}/child`, root)),
    } as never;
  };
  const api: ApmApi = {
    startTransaction: async (...a) => {
      calls.push(['startTransaction', ...a]);
      if (opts.rejectCode && a[0] === '') throw Object.assign(new Error('x'), { code: opts.rejectCode });
      return make('tx');
    },
  };
  return { api, calls };
}
const byId = (id: string) => perfActions.find((a) => a.id === id)!;

describe('perf actions', () => {
  it('are a well-formed catalogue and each call text names what it calls', async () => {
    expect(checkCatalogue(perfActions)).toEqual([]);
    for (const action of perfActions) {
      const { api, calls } = fake({ staleAfterFinish: true });
      await action.run(api);
      expect(action.call, action.id).toContain(`Bugsee.${calls[0]![0] as string}(`);
    }
  });
  it('the transaction action sends what its call text shows', async () => {
    const { api, calls } = fake();
    await byId('transaction').run(api);
    expect(calls).toEqual([
      ['startTransaction', 'Playground checkout', 'ui.action', { cart: 2 }],
      ['tx.startChild', 'db.query', 'select cart'],
      ['tx/child.setAttribute', 'rows', 2],
      ['tx/child.finish'],
      ['tx.finish'],
    ]);
  });
  it('the status action finishes both spans with error', async () => {
    const { api, calls } = fake();
    await byId('status').run(api);
    expect(calls.map((c) => c[0])).toEqual(['startTransaction', 'tx.startChild', 'tx/child.setStatus', 'tx/child.finish', 'tx.finish']);
    expect(calls[3]).toEqual(['tx/child.finish', 'error']);
    expect(calls[4]).toEqual(['tx.finish', 'error']);
  });
  it('the rename action sets the name and the description', async () => {
    const { api, calls } = fake();
    await byId('rename').run(api);
    expect(calls.slice(1, 3)).toEqual([['tx.setName', 'ui.renamed'], ['tx.setDescription', 'renamed from code']]);
  });
  it('a setter the iOS SDK lacks is shown as unavailable and the spans are still finished', async () => {
    const a = fake({ failSetters: 'bugsee.updateSpan.unavailable' });
    expect(await byId('rename').run(a.api)).toBe('bugsee.updateSpan.unavailable');
    expect(a.calls.map((c) => c[0])).toContain('tx.finish');
    const b = fake({ failSetters: 'bugsee.updateSpan.unavailable' });
    expect(await byId('status').run(b.api)).toBe('bugsee.updateSpan.unavailable');
    expect(b.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['tx/child.finish', 'tx.finish']));
    await expect(byId('rename').run(fake({ failSetters: 'bugsee.updateSpan.failed' }).api)).rejects.toBeDefined();
  });
  it('the parent-first and finish-twice actions show the stale code instead of throwing', async () => {
    expect(await byId('parent-first').run(fake({ staleAfterFinish: true }).api)).toBe('bugsee.updateSpan.stale');
    expect(await byId('finish-twice').run(fake({ staleAfterFinish: true }).api)).toBe('bugsee.updateSpan.stale');
  });
  it('the invalid action shows the reject code instead of throwing', async () => {
    expect(await byId('invalid').run(fake({ rejectCode: 'bugsee.startTransaction.invalid' }).api)).toBe('bugsee.startTransaction.invalid');
  });
  it('the left-open action never finishes', async () => {
    const { calls, api } = fake();
    await byId('left-open').run(api);
    expect(calls).toEqual([['startTransaction', 'Playground left open', 'ui.action']]);
  });
});
