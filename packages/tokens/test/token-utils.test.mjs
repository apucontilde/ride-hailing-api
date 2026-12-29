import { describe, expect, it } from 'vitest';
import {
  flattenValues,
  readTokens,
  resolveAllValues,
  tokenLeaves,
} from '../scripts/token-utils.mjs';

describe('DTCG token reader', () => {
  it('reads explicit and group-inherited $type leaves', () => {
    const leaves = tokenLeaves({
      color: {
        $type: 'color',
        bg: { $value: '#FFFFFF' },
        accent: { $value: '#2F6F4F', $type: 'color' },
      },
      size: {
        $type: 'dimension',
        touch: { $value: '48px' },
      },
    });

    expect(leaves).toEqual([
      { path: 'color.bg', value: '#FFFFFF', type: 'color', syntax: 'dtcg-inherited-type' },
      { path: 'color.accent', value: '#2F6F4F', type: 'color', syntax: 'dtcg' },
      { path: 'size.touch', value: '48px', type: 'dimension', syntax: 'dtcg-inherited-type' },
    ]);
  });

  it('fails closed on legacy value/type leaves', () => {
    expect(() => tokenLeaves({ color: { bg: { value: '#FFFFFF', type: 'color' } } })).toThrow(
      /legacy value\/type is not accepted/,
    );
    expect(() => tokenLeaves({ color: { type: 'color', bg: { value: '#FFFFFF' } } })).toThrow(
      /legacy value\/type is not accepted/,
    );
    expect(() => tokenLeaves({ color: { bg: { $value: '#FFFFFF', type: 'color' } } })).toThrow(
      /legacy value\/type is not accepted/,
    );
  });

  it('fails closed on plain primitive leaves', () => {
    expect(() => tokenLeaves({ color: { bg: '#FFFFFF' } })).toThrow(/primitive leaf/);
  });

  it('resolves aliases from DTCG values', () => {
    const values = flattenValues({
      palette: { green: { $type: 'color', 0: { $value: '#2F6F4F' } } },
      color: { $type: 'color', action: { $value: '{palette.green.0}' } },
    });
    expect(resolveAllValues(values)['color.action']).toBe('#2F6F4F');
  });

  it('accepts every checked-in token file as DTCG', () => {
    for (const file of [
      'base.json',
      'rider.json',
      'rider-dark.json',
      'driver.json',
      'driver-light.json',
      'driver-dark.json',
    ]) {
      expect(() => tokenLeaves(readTokens(file))).not.toThrow();
    }
  });
});
