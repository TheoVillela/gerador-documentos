import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorName, log, type LogFields } from '../../../src/infra/log';

afterEach(() => vi.restoreAllMocks());

describe('log', () => {
  it.each([
    ['info', 'log'],
    ['warn', 'warn'],
    ['error', 'error'],
  ] as const)('%s: uma linha JSON com level e event, no console.%s', (level, method) => {
    const spy = vi.spyOn(console, method).mockImplementation(() => {});

    log[level]({ event: 'order.created', order_id: 'id-1', duration_ms: 12 });

    expect(spy).toHaveBeenCalledOnce();
    expect(JSON.parse(String(spy.mock.calls[0]?.[0]))).toEqual({
      level,
      event: 'order.created',
      order_id: 'id-1',
      duration_ms: 12,
    });
  });

  it('errorName devolve só o nome, nunca a mensagem', () => {
    const err = new Error('zzq.cliente@example.com 529.982.247-25');
    err.name = 'D1Error';
    expect(errorName(err)).toBe('D1Error');
  });

  it('campos pessoais nem compilam como campo de log', () => {
    // Checado pelo `tsc` (npm run typecheck): se algum destes compilar, o @ts-expect-error falha.
    const fields: LogFields[] = [
      // @ts-expect-error e-mail não é campo de log
      { event: 'x', email: 'zzq@example.com' },
      // @ts-expect-error dados do formulário não são campo de log
      { event: 'x', formData: {} },
      // @ts-expect-error CPF não é campo de log
      { event: 'x', cpf: '52998224725' },
      // @ts-expect-error nome não é campo de log
      { event: 'x', name: 'Zzq' },
      // @ts-expect-error endereço não é campo de log
      { event: 'x', address: 'Rua Zzq' },
      // @ts-expect-error token não é campo de log
      { event: 'x', token: 'abc' },
    ];
    expect(fields).toHaveLength(6);
  });
});
