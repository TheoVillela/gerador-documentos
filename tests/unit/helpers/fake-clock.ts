import type { Clock } from '../../../src/domain/ports';

/**
 * Relógio falso para testes: o tempo só anda quando o teste manda.
 * Cada chamada a now() devolve uma cópia, para ninguém alterar o instante por fora.
 */
export class FakeClock implements Clock {
  private current: Date;

  constructor(start: Date | string = '2026-01-15T12:00:00.000Z') {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(instant: Date | string): void {
    this.current = new Date(instant);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}
