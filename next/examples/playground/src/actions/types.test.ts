import { describe, expect, it } from 'vitest';
import { checkCatalogue, type Action } from './types';

const ok: Action<never> = { id: 'a', title: 'A', call: 'x()', expect: 'y', run: async () => 'z' };

describe('checkCatalogue', () => {
  it('accepts a good list', () => expect(checkCatalogue([ok])).toEqual([]));
  it('reports duplicates and empty fields, each by id', () => {
    expect(checkCatalogue([ok, ok])).toEqual(['duplicate id a']);
    expect(checkCatalogue([{ ...ok, id: 'b', title: ' ' }])).toEqual(['b: empty title']);
    expect(checkCatalogue([{ ...ok, id: 'c', call: '' }])).toEqual(['c: empty call']);
    expect(checkCatalogue([{ ...ok, id: 'd', expect: '  ' }])).toEqual(['d: empty expect']);
  });
});
