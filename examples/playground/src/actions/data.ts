import type { DataApi } from '@bugsee/capacitor';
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

export const dataActions: ReadonlyArray<Action<DataApi>> = [
  {
    id: 'set-user',
    title: 'Set user identifier',
    call: "Bugsee.setUserIdentifier('playground-user')",
    expect: 'Reports created after this show the user "playground-user".',
    run: async (api) => (await api.setUserIdentifier('playground-user'), done()),
  },
  {
    id: 'get-user',
    title: 'Read user identifier',
    call: 'Bugsee.getUserIdentifier()',
    expect: 'Shows "playground-user" after Set, and "none" after Clear.',
    run: async (api) => (await api.getUserIdentifier()) ?? 'none',
  },
  {
    id: 'clear-user',
    title: 'Clear user identifier',
    call: 'Bugsee.clearUserIdentifier()',
    expect: 'Later reports carry no user.',
    run: async (api) => (await api.clearUserIdentifier(), done()),
  },
  {
    id: 'attr-string',
    title: 'Set string attribute',
    call: "Bugsee.setAttribute('plan', 'pro')",
    expect: 'Reports show the attribute plan = pro.',
    run: async (api) => (await api.setAttribute('plan', 'pro'), done()),
  },
  {
    id: 'attr-number',
    title: 'Set number attribute',
    call: "Bugsee.setAttribute('seats', 3)",
    expect: 'Reports show the attribute seats = 3.',
    run: async (api) => (await api.setAttribute('seats', 3), done()),
  },
  {
    id: 'attr-boolean',
    title: 'Set boolean attribute',
    call: "Bugsee.setAttribute('beta', true)",
    expect: 'Reports show the attribute beta = true.',
    run: async (api) => (await api.setAttribute('beta', true), done()),
  },
  {
    id: 'attr-oversize',
    title: 'Set an oversized attribute (refused)',
    call: "Bugsee.setAttribute('oversize', 'x'.repeat(100000))",
    expect: 'The call is refused with bugsee.setAttribute.failed because the SDK drops a value that large; Read all attributes does not list "oversize", and a value set earlier under the same name stays.',
    run: async (api) => refused(() => api.setAttribute('oversize', 'x'.repeat(100000))),
  },
  {
    id: 'attr-get',
    title: 'Read attribute "plan"',
    call: "Bugsee.getAttribute('plan')",
    expect: 'Shows "pro" after Set string, and "none" after Clear.',
    run: async (api) => {
      const value = await api.getAttribute('plan');
      return value === null ? 'none' : JSON.stringify(value);
    },
  },
  {
    id: 'attr-all',
    title: 'Read all attributes',
    call: 'Bugsee.getAllAttributes()',
    expect: 'Shows every attribute set so far as JSON.',
    run: async (api) => JSON.stringify(await api.getAllAttributes()),
  },
  {
    id: 'attr-clear-one',
    title: 'Clear attribute "plan"',
    call: "Bugsee.clearAttribute('plan')",
    expect: '"plan" disappears from Read all attributes.',
    run: async (api) => (await api.clearAttribute('plan'), done()),
  },
  {
    id: 'attr-clear',
    title: 'Clear all attributes',
    call: 'Bugsee.clearAllAttributes()',
    expect: 'Read all attributes shows {}.',
    run: async (api) => (await api.clearAllAttributes(), done()),
  },
  {
    id: 'event',
    title: 'Send an event with parameters',
    call: "Bugsee.event('purchase', { sku: 'demo-1', qty: 2 })",
    expect: 'The next report lists the event "purchase" with sku and qty.',
    run: async (api) => (await api.event('purchase', { sku: 'demo-1', qty: 2 }), done()),
  },
  {
    id: 'trace',
    title: 'Send a trace value',
    call: "Bugsee.trace('cart_value', 42.5)",
    expect: 'The next report shows the trace "cart_value" with 42.5.',
    run: async (api) => (await api.trace('cart_value', 42.5), done()),
  },
];
