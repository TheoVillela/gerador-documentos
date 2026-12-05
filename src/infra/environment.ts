/**
 * Em que ambiente o Worker roda, lido da var `ENVIRONMENT` (wrangler.jsonc: `production` no
 * topo, `staging` no env de staging; `development` só no `.dev.vars` local).
 *
 * Ausente ou desconhecida = `production`, o mais restritivo: esquecer a var num deploy novo
 * nunca afrouxa as travas (chave de teste recusada), só pode deixar o dev mais chato.
 */
export type AppEnvironment = 'production' | 'staging' | 'development';

const KNOWN: ReadonlySet<string> = new Set<AppEnvironment>([
  'production',
  'staging',
  'development',
]);

export function parseEnvironment(value: string | undefined): AppEnvironment {
  const normalized = (value ?? '').trim().toLowerCase();
  return isAppEnvironment(normalized) ? normalized : 'production';
}

function isAppEnvironment(value: string): value is AppEnvironment {
  return KNOWN.has(value);
}
