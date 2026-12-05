import { describe, expect, it } from 'vitest';
import {
  RATE_LIMIT_PERIOD_SECONDS,
  RATE_LIMITS,
  type RateLimitName,
} from '../../src/api/rate-limit';
import { parseEnvironment } from '../../src/infra/environment';
import { rateLimitBindingName, readWranglerConfig } from '../helpers/wrangler-config';

const NAMES = Object.keys(RATE_LIMITS) as RateLimitName[];

/**
 * Os números do limite moram só no wrangler.jsonc (o binding); o código conhece os nomes.
 * Este teste impede que os dois se afastem e que staging e produção divirjam.
 */
describe.each([
  { label: 'produção', env: undefined, environment: 'production' },
  { label: 'staging', env: 'staging', environment: 'staging' },
])('wrangler.jsonc ($label)', ({ env, environment }) => {
  const config = readWranglerConfig(env);

  it('tem exatamente um binding por limitador de RATE_LIMITS, no período do código', () => {
    const names = config.ratelimits.map((r) => r.name);
    expect([...names].sort()).toEqual(NAMES.map(rateLimitBindingName).sort());
    expect(new Set(names).size).toBe(names.length);
    for (const binding of config.ratelimits) {
      expect(binding.simple.period).toBe(RATE_LIMIT_PERIOD_SECONDS);
      expect(Number.isInteger(binding.simple.limit) && binding.simple.limit > 0).toBe(true);
    }
  });

  it(`ENVIRONMENT = ${environment}`, () => {
    expect(config.vars.ENVIRONMENT).toBe(environment);
    expect(parseEnvironment(String(config.vars.ENVIRONMENT))).toBe(environment);
  });
});

describe('wrangler.jsonc: staging igual a produção', () => {
  it('mesmo limite e período em cada binding (staging testa o que vai para produção)', () => {
    const simpleByName = (env?: string) =>
      Object.fromEntries(readWranglerConfig(env).ratelimits.map((r) => [r.name, r.simple]));
    expect(simpleByName('staging')).toEqual(simpleByName());
  });

  it('namespace_id inteiro e único entre produção e staging (contadores nunca se misturam)', () => {
    const ids = [
      ...readWranglerConfig().ratelimits,
      ...readWranglerConfig('staging').ratelimits,
    ].map((r) => r.namespace_id);
    for (const id of ids) expect(id).toMatch(/^[1-9]\d*$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('período aceito pela Cloudflare (10 ou 60 s)', () => {
    expect([10, 60]).toContain(RATE_LIMIT_PERIOD_SECONDS);
  });
});
