import { describe, expect, it } from 'vitest';
import { FakeClock } from './fake-clock';

describe('FakeClock (helper de teste)', () => {
  it('set muda o instante atual e advance soma milissegundos', () => {
    const clock = new FakeClock();

    clock.set('2026-05-01T00:00:00.000Z');
    clock.advance(1500);

    expect(clock.now().toISOString()).toBe('2026-05-01T00:00:01.500Z');
  });

  it('alterar o Date devolvido por now() não muda o relógio', () => {
    const clock = new FakeClock('2026-05-01T00:00:00.000Z');

    clock.now().setFullYear(1999);

    expect(clock.now().toISOString()).toBe('2026-05-01T00:00:00.000Z');
  });
});
