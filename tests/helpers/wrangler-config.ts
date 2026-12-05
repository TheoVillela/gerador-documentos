import { join } from 'node:path';
import { experimental_readRawConfig, unstable_readConfig } from 'wrangler';
import type { RateLimitName } from '../../src/api/rate-limit';

const CONFIG = join(import.meta.dirname, '../../wrangler.jsonc');

/**
 * Lê o wrangler.jsonc já resolvido para um ambiente (`undefined` = produção, o topo).
 * ATENÇÃO: `unstable_readConfig` é API instável do Wrangler; num upgrade ela pode mudar de nome
 * ou de formato e quebrar estes testes (não o deploy). Se quebrar, troque pela API nova
 * (`experimental_readRawConfig` ou a que a versão oferecer) ou por um parser de JSONC.
 */
export function readWranglerConfig(env?: string) {
  return unstable_readConfig({ config: CONFIG, env }, { hideWarnings: true });
}

/** Nomes dos ambientes declarados em `env` (o topo, produção, não entra). Mesma ressalva: API experimental. */
export function wranglerEnvNames(): string[] {
  return Object.keys(experimental_readRawConfig({ config: CONFIG }).rawConfig.env ?? {});
}

/** Nome do binding de um limitador (`order_pdf_ip` → `RATE_LIMIT_ORDER_PDF_IP`), como no deps.ts. */
export function rateLimitBindingName(name: RateLimitName): string {
  return `RATE_LIMIT_${name.toUpperCase()}`;
}

/** O `simple` (limite e período) de um limitador no wrangler.jsonc do ambiente. */
export function rateLimitSettings(name: RateLimitName, env?: string) {
  const binding = readWranglerConfig(env).ratelimits.find(
    (r) => r.name === rateLimitBindingName(name),
  );
  if (!binding) throw new Error(`binding ${rateLimitBindingName(name)} not found`);
  return binding.simple;
}
