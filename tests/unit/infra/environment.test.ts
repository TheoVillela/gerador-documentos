import { describe, expect, it } from 'vitest';
import { parseEnvironment } from '../../../src/infra/environment';

describe('parseEnvironment', () => {
  it.each([
    ['production', 'production'],
    ['staging', 'staging'],
    ['development', 'development'],
    [' Staging ', 'staging'],
    ['DEVELOPMENT', 'development'],
  ] as const)('%j → %s', (value, expected) => {
    expect(parseEnvironment(value)).toBe(expected);
  });

  it.each([undefined, '', 'dev', 'prod', 'test', 'local', 'staging2'])(
    'ausente ou desconhecido (%j) = production, o mais restritivo',
    (value) => {
      expect(parseEnvironment(value)).toBe('production');
    },
  );
});
